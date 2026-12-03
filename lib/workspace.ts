import type { RowDataPacket } from "mysql2";
import { presentCompanySummary } from "@/lib/account";
import { preparePayments, presentPayment } from "@/lib/admin-panel";
import { audit } from "@/lib/audit";
import { getPool } from "@/lib/db";
import { fail, iso, newId, readJson, text } from "@/lib/http";
import { createMailbox } from "@/lib/mailboxes";
import { preparePanelTables } from "@/lib/schema-v2";
import { requireCompanyAdmin } from "@/lib/session";
import { addAccountAlias, removeAccountAlias, stalwartConfigured, StalwartError } from "@/lib/stalwart";

type Row = RowDataPacket & Record<string, unknown>;

function num(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function bytesOf(row: Row) {
  if (row.used_bytes !== null && row.used_bytes !== undefined) return num(row.used_bytes);
  return Math.round(num(row.used_gb) * 1024 ** 3);
}

function parseAddress(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at <= 0 || email.length > 160) return null;
  const localPart = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(localPart)) return null;
  if (!/^(?!-)(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}$/.test(domain)) return null;
  return { email, localPart, domain };
}

/* ------------------------------------------------- GET /api/company/mailboxes */

export async function companyMailboxes(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  await preparePanelTables();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>(
    `SELECT m.id, m.email, m.status, m.used_gb, m.used_bytes, m.storage_gb, m.created_at,
            u.id AS user_id, u.name AS user_name, u.last_login_at,
            (SELECT COUNT(*) FROM mailbox_aliases a WHERE a.mailbox_id = m.id) AS alias_count
     FROM mailboxes m
     LEFT JOIN users u ON u.email = m.email AND u.role = 'employee' AND u.company_id = m.company_id
     WHERE m.company_id = ? ORDER BY m.email ASC`,
    [context.company.id],
  );
  const perMailboxGb = num(context.company.storage_gb);
  const mailboxes = rows.map((row) => {
    const usedBytes = bytesOf(row);
    const storageGb = row.storage_gb === null || row.storage_gb === undefined ? perMailboxGb : num(row.storage_gb);
    return {
      mailboxId: row.id,
      email: row.email,
      name: row.user_name ?? null,
      userId: row.user_id ?? null,
      status: row.status,
      usedBytes,
      usedGb: Math.round((usedBytes / 1024 ** 3) * 1000) / 1000,
      storageGb,
      usedPercent: storageGb > 0 ? Math.round((usedBytes / (storageGb * 1024 ** 3)) * 1000) / 10 : 0,
      aliasCount: num(row.alias_count),
      lastLoginAt: iso(row.last_login_at as Date | null),
      createdAt: iso(row.created_at as Date),
    };
  });
  const allowed = num(context.company.mailbox_limit);
  return Response.json({
    success: true,
    summary: {
      used: mailboxes.length,
      allowed,
      remaining: Math.max(allowed - mailboxes.length, 0),
      storageUsedBytes: mailboxes.reduce((sum, item) => sum + item.usedBytes, 0),
      storageAllowedGb: perMailboxGb * allowed,
    },
    mailboxes,
  });
}

/* ------------------------------------------------- GET /api/workspace/billing */

export async function workspaceBilling(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  await preparePayments();
  const [rows] = await getPool().query<Row[]>(
    `SELECT o.id, o.plan_id, o.plan_name, o.amount_inr, o.gst_paise, o.amount_paise, o.currency, o.company_name,
            o.company_domain, o.admin_name, o.admin_email, o.contact_number, o.status, o.payment_method,
            o.razorpay_payment_id, o.created_at, o.paid_at, ? AS company_id
     FROM orders o
     LEFT JOIN onboarding_records r ON r.payment_id = o.id
     WHERE (r.company_id = ? OR o.id = ? OR o.admin_email = ?) AND o.status <> 'pending_payment'
     ORDER BY o.created_at DESC LIMIT 100`,
    [context.company.id, context.company.id, context.company.payment_id ?? "", context.company.admin_email],
  );
  const invoices = rows.map((row) => presentPayment(row, false));
  return Response.json({
    success: true,
    subscription: presentCompanySummary(context.company)?.subscription ?? null,
    totalPaid: invoices.filter((item) => item.status === "paid").reduce((sum, item) => sum + num(item.totalAmount), 0),
    currency: "INR",
    invoices,
  });
}

/* ------------------------------------------------------ aliases (routing) */

function presentAlias(row: Row) {
  return {
    aliasId: row.id,
    alias: row.alias_email,
    mailbox: row.mailbox_email,
    mailboxId: row.mailbox_id,
    status: row.status,
    createdAt: iso(row.created_at as Date),
  };
}

const ALIAS_SELECT = `
  SELECT a.id, a.alias_email, a.mailbox_id, a.status, a.created_at, m.email AS mailbox_email
  FROM mailbox_aliases a JOIN mailboxes m ON m.id = a.mailbox_id`;

export async function listAliases(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  await preparePanelTables();
  const [rows] = await getPool().query<Row[]>(`${ALIAS_SELECT} WHERE m.company_id = ? ORDER BY a.alias_email ASC`, [context.company.id]);
  return Response.json({ success: true, count: rows.length, aliases: rows.map(presentAlias) });
}

/** body: { "alias": "sales@company.com", "mailbox": "priya@company.com" } */
export async function createAlias(request: Request) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const alias = parseAddress(parsed.body.alias);
  const target = parseAddress(parsed.body.mailbox);
  if (!alias) return fail(400, "alias must be a valid address, for example sales@yourcompany.com");
  if (!target) return fail(400, "mailbox must be one of this company's mailbox addresses");
  if (alias.email === target.email) return fail(400, "alias and mailbox must be different addresses");
  await preparePanelTables();
  const pool = getPool();
  const [domains] = await pool.query<Row[]>("SELECT verified FROM domains WHERE company_id = ? AND domain = ? LIMIT 1", [
    context.company.id,
    alias.domain,
  ]);
  if (!domains[0] || !domains[0].verified) return fail(409, "The alias domain must be a verified domain of this company");
  const [mailboxes] = await pool.query<Row[]>("SELECT id, status FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1", [
    context.company.id,
    target.email,
  ]);
  const mailbox = mailboxes[0];
  if (!mailbox) return fail(404, "Mailbox was not found for this company");
  if (mailbox.status !== "active") return fail(409, "The mailbox is suspended");
  // Aliases left behind by a deleted mailbox (tables without a foreign key) are cleared before the checks.
  await pool.query("DELETE a FROM mailbox_aliases a LEFT JOIN mailboxes m ON m.id = a.mailbox_id WHERE m.id IS NULL");
  const [mailboxTaken] = await pool.query<Row[]>("SELECT id FROM mailboxes WHERE email = ? LIMIT 1", [alias.email]);
  const [userTaken] = await pool.query<Row[]>("SELECT id FROM users WHERE email = ? LIMIT 1", [alias.email]);
  const [aliasTaken] = await pool.query<Row[]>("SELECT id FROM mailbox_aliases WHERE alias_email = ? LIMIT 1", [alias.email]);
  if (mailboxTaken.length || userTaken.length || aliasTaken.length) return fail(409, "This address is already in use");
  const [count] = await pool.query<Row[]>(
    "SELECT COUNT(*) AS n FROM mailbox_aliases a JOIN mailboxes m ON m.id = a.mailbox_id WHERE m.company_id = ?",
    [context.company.id],
  );
  const cap = Math.max(num(context.company.mailbox_limit) * 10, 10);
  if (num(count[0]?.n) >= cap) return fail(409, `Alias limit reached. This plan allows ${cap}.`);
  if (stalwartConfigured()) {
    try {
      await addAccountAlias(target.email, alias.email);
    } catch (error) {
      console.error("[stalwart]", error);
      const detail = error instanceof StalwartError ? error.message : "The mail server could not add the alias";
      return fail(502, `${detail}. Nothing was changed; try again in a moment.`);
    }
  }
  const now = new Date();
  const id = newId("als");
  await pool.query(
    "INSERT INTO mailbox_aliases (id, mailbox_id, alias_email, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
    [id, mailbox.id, alias.email, now, now],
  );
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "alias.create",
    entityType: "mailbox_alias",
    entityId: id,
    newValues: { alias: alias.email, mailbox: target.email },
  });
  const [rows] = await pool.query<Row[]>(`${ALIAS_SELECT} WHERE a.id = ? LIMIT 1`, [id]);
  return Response.json({ success: true, message: "Alias created", alias: presentAlias(rows[0]) }, { status: 201 });
}

export async function deleteAlias(request: Request, aliasId: string) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  await preparePanelTables();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>(`${ALIAS_SELECT} WHERE a.id = ? AND m.company_id = ? LIMIT 1`, [aliasId.slice(0, 40), context.company.id]);
  const alias = rows[0];
  if (!alias) return fail(404, "Alias was not found for this company");
  if (stalwartConfigured()) {
    try {
      await removeAccountAlias(String(alias.mailbox_email), String(alias.alias_email));
    } catch (error) {
      console.error("[stalwart]", error);
      const detail = error instanceof StalwartError ? error.message : "The mail server could not remove the alias";
      return fail(502, `${detail}. Nothing was changed; try again in a moment.`);
    }
  }
  await pool.query("DELETE FROM mailbox_aliases WHERE id = ?", [alias.id]);
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "alias.delete",
    entityType: "mailbox_alias",
    entityId: String(alias.id),
    oldValues: { alias: alias.alias_email, mailbox: alias.mailbox_email },
  });
  return Response.json({ success: true, message: "Alias deleted", aliasId: alias.id });
}

/* --------------------------------------------- POST /api/workspace/team/invite */

/**
 * body: { "email": "priya@company.com", "name"?: "Priya Shah" }
 * Uses the same mailbox creation as POST /api/mailboxes (plan limit, verified domain), then stores the person's name.
 */
export async function inviteTeamMember(request: Request) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const email = parseAddress(parsed.body.email);
  if (!email) return fail(400, "email must be a valid mailbox address");
  const name = text(parsed.body.name, 120).replace(/\s+/g, " ");
  if (parsed.body.name !== undefined && name.length < 2) return fail(400, "name must be at least 2 characters");

  const forwarded = new Request(request.url, {
    method: "POST",
    headers: { authorization: request.headers.get("authorization") ?? "", "content-type": "application/json" },
    body: JSON.stringify({ email: email.email }),
  });
  const result = await createMailbox(forwarded);
  if (result.status !== 201) return Response.json(result.body, { status: result.status });

  const pool = getPool();
  if (name) {
    await pool.query("UPDATE users SET name = ?, updated_at = ? WHERE email = ? AND role = 'employee' AND company_id = ?", [
      name,
      new Date(),
      email.email,
      context.company.id,
    ]);
  }
  const [users] = await pool.query<Row[]>("SELECT id FROM users WHERE email = ? AND role = 'employee' LIMIT 1", [email.email]);
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "team.invite",
    entityType: "user",
    entityId: (users[0]?.id as string | undefined) ?? null,
    newValues: { email: email.email, name: name || null },
  });
  return Response.json(
    {
      ...(result.body as Record<string, unknown>),
      message: "Team member added. Share the temporary password privately; they should change it after the first login.",
      member: { userId: users[0]?.id ?? null, email: email.email, name: name || email.localPart, role: "employee" },
    },
    { status: 201 },
  );
}
