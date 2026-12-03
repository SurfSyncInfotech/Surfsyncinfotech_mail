/**
 * Notifications: an in-app list for super admins and company admins (the panels' bell) plus email.
 *
 * New paid order -> every super admin gets a notification and an email (so the order is not missed: the company
 * admin's login stays hidden until the super admin completes onboarding); the buyer gets a confirmation.
 * Nothing here can fail an order: every problem is logged and swallowed. Passwords are never put in a notification or email.
 *
 * Email needs NOTIFY_FROM_MAILBOX (an existing mailbox on the mail server, for example info@yourdomain) and the mail server
 * connection. Without them only the in-app notifications are created.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { findPlanLimits } from "@/lib/catalog";
import { getPool } from "@/lib/db";
import { createDomainRecord } from "@/lib/domains";
import { fail, iso, newId, paging, parseJsonColumn, readJson, validEmail } from "@/lib/http";
import type { CheckoutOrder } from "@/lib/orders";
import { preparePanelTables } from "@/lib/schema-v2";
import { requireSession } from "@/lib/session";
import { stalwartConfigured } from "@/lib/stalwart";
import { sendMessage } from "@/lib/stalwart-mail";

type Row = RowDataPacket & Record<string, unknown>;

export type NewNotification = {
  userId: string | null;
  companyId?: string | null;
  type: string;
  title: string;
  message: string;
  priority?: "low" | "normal" | "high" | "urgent";
  actionUrl?: string | null;
  data?: Record<string, unknown> | null;
};

export async function createNotification(entry: NewNotification) {
  await preparePanelTables();
  await getPool().query(
    `INSERT INTO notifications (id, user_id, company_id, type, title, message, status, priority, action_url, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'unread', ?, ?, ?, ?)`,
    [newId("ntf"), entry.userId, entry.companyId ?? null, entry.type, entry.title.slice(0, 200), entry.message, entry.priority ?? "normal", entry.actionUrl ?? null, entry.data ? JSON.stringify(entry.data) : null, new Date()],
  );
}

/* ----------------------------------------------------------------- email */

const rupees = (value: number) => `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function fromMailbox() {
  const value = (process.env.NOTIFY_FROM_MAILBOX ?? "").trim().toLowerCase();
  return validEmail(value) ? value : "";
}

export async function sendNotificationEmail(to: string[], subject: string, text: string) {
  const from = fromMailbox();
  const recipients = [...new Set(to.map((address) => address.trim().toLowerCase()).filter(validEmail))];
  if (!from || !recipients.length || !stalwartConfigured()) return false;
  try {
    const sent = await sendMessage(from, { to: recipients, cc: [], bcc: [], subject, text, name: "SurfSync Mail" });
    return Boolean(sent);
  } catch (error) {
    console.error("[notifications] email not sent:", error instanceof Error ? error.message : error);
    return false;
  }
}

/** Where super admin emails go: the billing and sales addresses from the platform settings, else every super admin. */
async function superAdminRecipients(superAdminEmails: string[]) {
  try {
    const [rows] = await getPool().query<Row[]>("SELECT setting_key, setting_value FROM platform_settings WHERE setting_key IN ('billingEmail', 'salesEmail')");
    // The driver may return the JSON value already decoded (a plain address) or as JSON text ("\"a@b.com\""): accept both.
    const configured = rows
      .map((row) => {
        const value = row.setting_value;
        if (typeof value === "string" && validEmail(value.trim().toLowerCase())) return value.trim().toLowerCase();
        const decoded = parseJsonColumn<unknown>(value, "");
        return typeof decoded === "string" ? decoded.trim().toLowerCase() : "";
      })
      .filter((value) => validEmail(value));
    if (configured.length) return configured;
  } catch {
    // platform_settings may not exist yet: fall back to the super admins themselves
  }
  return superAdminEmails;
}

/* ------------------------------------------------------------ paid order */

/**
 * Called once when a paid order has created its workspace. Never throws.
 *  - adds the domain typed at checkout to the new company (unverified, DNS records ready), so it shows in Domains;
 *  - emails the buyer their sign-in details (the temporary password goes ONLY in that email);
 *  - notifies every super admin (in-app and email) with what happened; no password is ever put in a notification.
 * "password" is the company admin's temporary password, or null when that person already had an account.
 */
export async function notifyNewPaidOrder(order: CheckoutOrder, companyId: string, password: string | null = null) {
  try {
    await preparePanelTables();
    const limits =
      order.mailboxLimit && order.storageGb
        ? { mailboxes: order.mailboxLimit, storagePerMailboxGb: order.storageGb }
        : await findPlanLimits(order.planId).catch(() => null);
    const total = Math.round(order.amountPaise) / 100;
    const gst = Math.round(order.gstPaise) / 100;
    const includes = limits ? `${limits.mailboxes} mailboxes, ${limits.storagePerMailboxGb} GB each` : "see the plan";
    const adminEmail = order.adminEmail.trim().toLowerCase();
    const reference = order.razorpayPaymentId || order.id;
    const panel = (process.env.PANEL_URL ?? "https://mailapp.surfsyncinfotech.in").replace(/\/+$/, "");
    const domain = (order.companyDomain ?? "").trim().toLowerCase();

    const emailDomainLine = domain
      ? `Your domain ${domain} will be listed under Domains (add it there if you do not see it). Add the DNS records shown there at your domain provider, then press Verify. After that you can create mailboxes.`
      : "Add your domain under Domains, then add the DNS records and press Verify.";

    // 1. The buyer's sign-in details by email, sent first (while the domain is not yet local to the mail server, so it reaches their real inbox).
    const loginEmailSent = await sendNotificationEmail(
      [adminEmail],
      `Your SurfSync Mail ${order.planName} plan is confirmed - your sign-in details`,
      [
        `Hello ${order.adminName || "there"},`,
        "",
        "Thank you for choosing SurfSync Mail. Your payment is confirmed and your workspace is ready.",
        "",
        `Company: ${order.companyName}`,
        `Plan: ${order.planName}`,
        `Includes: ${includes}`,
        `Amount paid: ${rupees(total)} (including GST ${rupees(gst)})`,
        `Payment reference: ${reference}`,
        "",
        "Sign in to your Company Admin panel:",
        `${panel}/company/login`,
        `Email: ${adminEmail}`,
        password ? `Temporary password: ${password}` : "Password: the password you already use for your SurfSync Mail account.",
        ...(password ? ["Please change this password after your first sign-in."] : []),
        "",
        emailDomainLine,
        "",
        "If you have any questions, just reply to this email.",
        "SurfSync Mail",
      ].join("\n"),
    );

    // 3. The domain from checkout, added AFTER the email: once the mail server knows the domain it treats mail to it as local.
    let domainState: "added" | "exists" | "other" | "failed" | "none" = "none";
    if (domain) {
      try {
        const created = await createDomainRecord(companyId, domain);
        if (created.ok) domainState = "added";
        else if (created.status === 409) {
          const [mine] = await getPool().query<Row[]>("SELECT id FROM domains WHERE domain = ? AND company_id = ? LIMIT 1", [domain, companyId]);
          domainState = mine[0] ? "exists" : "other";
        } else domainState = "failed";
      } catch (error) {
        console.error("[notifications] domain not added:", error instanceof Error ? error.message : error);
        domainState = "failed";
      }
    }
    const domainLine =
      domainState === "added" || domainState === "exists"
        ? `Your domain ${domain} has been added. Open Domains, add the DNS records shown there at your domain provider, then press Verify. After that you can create mailboxes.`
        : domain
          ? `Add your domain ${domain} under Domains, then add the DNS records and press Verify.`
          : "Add your domain under Domains, then add the DNS records and press Verify.";

    // 4. In-app notifications. The super admin is told exactly what happened to the buyer's login.
    const data = { orderId: order.id, paymentReference: reference, companyId, planId: order.planId, planName: order.planName, amountInr: total, adminEmail, domain: domain || null, domainState, loginEmailSent };
    const loginLine = password
      ? loginEmailSent
        ? `Sign-in details were emailed to ${adminEmail}.`
        : `The sign-in email to ${adminEmail} could NOT be sent. Complete the onboarding for this payment to view the sign-in details and share them with the customer.`
      : `${adminEmail} already had an account, so no new password was created.`;
    const domainStatus =
      domainState === "added" ? `Domain ${domain} was added (not verified yet).`
      : domainState === "exists" ? `Domain ${domain} is already on the company.`
      : domainState === "other" ? `Domain ${domain} is already used by another company; the customer must contact support.`
      : domainState === "failed" ? `Domain ${domain} could not be added automatically; the customer can add it under Domains.`
      : "";
    const [superAdmins] = await getPool().query<Row[]>("SELECT id, email FROM users WHERE role = 'super_admin'");
    const adminMessage = [
      `${order.companyName} chose the ${order.planName} plan and paid ${rupees(total)} (price ${rupees(order.amountInr)} + GST ${rupees(gst)}).`,
      `Includes: ${includes}.`,
      `Company admin: ${order.adminName || "-"} <${adminEmail}>${order.contactNumber ? `, ${order.contactNumber}` : ""}.`,
      domainStatus,
      loginLine,
      `Payment reference: ${reference} (order ${order.id}).`,
    ]
      .filter(Boolean)
      .join("\n");
    for (const superAdmin of superAdmins) {
      await createNotification({
        userId: String(superAdmin.id),
        companyId,
        type: "order.paid",
        title: `New order: ${order.companyName} chose ${order.planName}`,
        message: adminMessage,
        priority: password && !loginEmailSent ? "urgent" : "high",
        data,
      });
    }
    const [companyAdmins] = await getPool().query<Row[]>("SELECT id FROM users WHERE email = ? AND role = 'company_admin' LIMIT 1", [adminEmail]);
    if (companyAdmins[0]) {
      await createNotification({
        userId: String(companyAdmins[0].id),
        companyId,
        type: "workspace.ready",
        title: `Your ${order.planName} plan is active`,
        message: `Thank you. Your payment of ${rupees(total)} for the ${order.planName} plan is confirmed. It includes ${includes}. ${domainLine}`,
        priority: "normal",
        data,
      });
    }

    // 5. The super admin's email (never contains the password).
    await sendNotificationEmail(
      await superAdminRecipients(superAdmins.map((row) => String(row.email))),
      `New order: ${order.companyName} - ${order.planName} (${rupees(total)})`,
      [
        "A customer has paid for a plan.",
        "",
        `Company: ${order.companyName}`,
        `Plan: ${order.planName}`,
        `Amount paid: ${rupees(total)} (price ${rupees(order.amountInr)} + GST ${rupees(gst)})`,
        `Includes: ${includes}`,
        `Company admin: ${order.adminName || "-"} <${adminEmail}>`,
        ...(order.contactNumber ? [`Phone: ${order.contactNumber}`] : []),
        ...(domainStatus ? [domainStatus] : []),
        loginLine,
        `Payment reference: ${reference}`,
        `Order: ${order.id}`,
        "",
        `Open the Super Admin panel (${panel}/admin) to see the company.`,
      ].join("\n"),
    );
  } catch (error) {
    console.error("[notifications] new order notification failed:", error instanceof Error ? error.message : error);
  }
}

/* -------------------------------------------------------------------- API */

function present(row: Row) {
  return {
    notificationId: row.id,
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    priority: row.priority,
    status: row.status,
    actionUrl: row.action_url ?? null,
    data: parseJsonColumn<Record<string, unknown> | null>(row.data, null),
    createdAt: iso(row.created_at as Date),
    readAt: iso(row.read_at as Date | null),
  };
}

/** GET /api/notifications?status=unread|read|archived|all&limit=50&offset=0  (super admin and company admin: their own) */
export async function listNotifications(request: Request) {
  const session = await requireSession(request, ["super_admin", "company_admin"]);
  if ("error" in session) return session.error;
  await preparePanelTables();
  const { limit, offset, params } = paging(request, 50, 200);
  const status = params.get("status") ?? "all";
  if (!["unread", "read", "archived", "all"].includes(status)) return fail(400, "status must be unread, read, archived, or all");
  const where = ["user_id = ?"];
  const values: unknown[] = [session.user.id];
  if (status === "all") where.push("status <> 'archived'");
  else {
    where.push("status = ?");
    values.push(status);
  }
  const pool = getPool();
  const [total] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM notifications WHERE ${where.join(" AND ")}`, values);
  const [unread] = await pool.query<Row[]>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND status = 'unread'", [session.user.id]);
  const [rows] = await pool.query<Row[]>(`SELECT * FROM notifications WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, [...values, limit, offset]);
  return Response.json({ success: true, total: Number(total[0]?.n ?? 0), unread: Number(unread[0]?.n ?? 0), limit, offset, notifications: rows.map(present) });
}

/** POST /api/notifications/read  body: { "ids": ["ntf_..."] } or { "all": true }, optional "status": "read" (default) or "archived" */
export async function markNotifications(request: Request) {
  const session = await requireSession(request, ["super_admin", "company_admin"]);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const status = parsed.body.status === undefined ? "read" : parsed.body.status;
  if (status !== "read" && status !== "archived") return fail(400, "status must be read or archived");
  await preparePanelTables();
  const pool = getPool();
  const now = new Date();
  if (parsed.body.all === true) {
    const [result] = await pool.query<ResultSetHeader>(
      "UPDATE notifications SET status = ?, read_at = COALESCE(read_at, ?) WHERE user_id = ? AND status = 'unread'",
      [status, now, session.user.id],
    );
    return Response.json({ success: true, updated: result.affectedRows });
  }
  const ids = Array.isArray(parsed.body.ids) ? parsed.body.ids.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id)) : [];
  if (!ids.length || ids.length > 200) return fail(400, 'Send "ids" (1 to 200 notification ids) or { "all": true }');
  const [result] = await pool.query<ResultSetHeader>(
    "UPDATE notifications SET status = ?, read_at = COALESCE(read_at, ?) WHERE user_id = ? AND id IN (?)",
    [status, now, session.user.id, ids],
  );
  return Response.json({ success: true, updated: result.affectedRows });
}
