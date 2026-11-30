import { randomBytes } from "crypto";
import type { RowDataPacket } from "mysql2";
import { audit, prepareAudit } from "@/lib/audit";
import { hashPassword } from "@/lib/auth";
import { prepareCatalog } from "@/lib/catalog";
import { getPool } from "@/lib/db";
import { day, fail, iso, newId, paging, parseJsonColumn, readJson, text, validEmail, type JsonBody } from "@/lib/http";
import { prepareOnboarding } from "@/lib/onboarding";
import { prepareOrders } from "@/lib/orders";
import { preparePanelTables } from "@/lib/schema-v2";
import { requireSession, type CompanyRecord } from "@/lib/session";

type Row = RowDataPacket & Record<string, unknown>;

async function requireSuperAdmin(request: Request) {
  return requireSession(request, ["super_admin"]);
}

function num(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function bytesOf(row: Row) {
  if (row.used_bytes !== null && row.used_bytes !== undefined) return num(row.used_bytes);
  return Math.round(num(row.used_gb) * 1024 ** 3);
}

function gb(bytes: number) {
  return Math.round((bytes / 1024 ** 3) * 1000) / 1000;
}

function presentCompany(company: CompanyRecord) {
  return {
    companyId: company.id,
    name: company.name,
    status: company.status,
    adminEmail: company.admin_email,
    createdAt: iso(company.created_at),
    subscription: company.plan_name
      ? {
          planId: company.plan_id ?? null,
          planName: company.plan_name,
          status: company.subscription_status,
          billingCycle: company.billing_cycle,
          mailboxLimit: company.mailbox_limit,
          storageGbPerMailbox: company.storage_gb,
          amount: company.amount === null || company.amount === undefined ? null : Number(company.amount),
          currency: company.currency ?? null,
          renewalDate: day(company.renewal_date),
        }
      : null,
  };
}

/* ---------------------------------------------------------------- payments */

// A payment (order) belongs to a company through onboarding_records or companies.payment_id.
const PAYMENTS_SQL = `
  SELECT o.id, o.plan_id, o.plan_name, o.amount_inr, o.gst_paise, o.amount_paise, o.currency, o.company_name,
         o.company_domain, o.admin_name, o.admin_email, o.contact_number, o.status, o.payment_method,
         o.razorpay_payment_id, o.created_at, o.paid_at,
         COALESCE(r.company_id, c.id) AS company_id
  FROM orders o
  LEFT JOIN onboarding_records r ON r.payment_id = o.id
  LEFT JOIN companies c ON c.payment_id = o.id`;

export async function preparePayments() {
  await prepareOrders();
  await prepareOnboarding();
}

export function presentPayment(row: Row, includeContact: boolean) {
  const payment: Record<string, unknown> = {
    paymentId: row.id,
    invoiceNumber: row.id,
    companyId: row.company_id ?? null,
    companyName: row.company_name,
    companyDomain: row.company_domain,
    adminName: row.admin_name,
    adminEmail: row.admin_email,
    planId: row.plan_id,
    planName: row.plan_name,
    billingCycle: "monthly",
    baseAmount: num(row.amount_inr),
    gstAmount: num(row.gst_paise) / 100,
    totalAmount: num(row.amount_paise) / 100,
    currency: row.currency,
    status: row.status,
    method: row.payment_method ?? null,
    razorpayPaymentId: row.razorpay_payment_id ?? null,
    createdAt: iso(row.created_at as Date),
    paidAt: iso(row.paid_at as Date | null),
  };
  if (includeContact) payment.contactNumber = row.contact_number;
  return payment;
}

/* ------------------------------------------------------- GET /companies/{id} */

export async function companyDetail(request: Request, id: string) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  await preparePayments();
  await preparePanelTables();
  await prepareAudit();
  const pool = getPool();
  const [companies] = await pool.query<(RowDataPacket & CompanyRecord)[]>("SELECT * FROM companies WHERE id = ? LIMIT 1", [id.slice(0, 40)]);
  const company = companies[0];
  if (!company) return fail(404, "Company not found");

  const [domains] = await pool.query<Row[]>(
    "SELECT id, domain, verified, verified_at, created_at, dns_json FROM domains WHERE company_id = ? ORDER BY domain ASC",
    [company.id],
  );
  const [mailboxes] = await pool.query<Row[]>(
    `SELECT m.id, m.email, m.status, m.used_gb, m.used_bytes, m.storage_gb, m.created_at, u.name AS user_name, u.last_login_at
     FROM mailboxes m LEFT JOIN users u ON u.email = m.email AND u.role = 'employee'
     WHERE m.company_id = ? ORDER BY m.email ASC`,
    [company.id],
  );
  const [admins] = await pool.query<Row[]>(
    "SELECT id, name, email, phone, last_login_at, created_at FROM users WHERE role = 'company_admin' AND (company_id = ? OR email = ?) LIMIT 1",
    [company.id, company.admin_email],
  );
  const [payments] = await pool.query<Row[]>(
    `${PAYMENTS_SQL} WHERE r.company_id = ? OR c.id = ? OR o.admin_email = ? ORDER BY o.created_at DESC LIMIT 50`,
    [company.id, company.id, company.admin_email],
  );
  const [activity] = await pool.query<Row[]>(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.created_at, u.email AS actor_email
     FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.company_id = ? ORDER BY a.created_at DESC LIMIT 20`,
    [company.id],
  );

  const usedBytes = mailboxes.reduce((sum, row) => sum + bytesOf(row), 0);
  const allocatedGb = num(company.storage_gb) * num(company.mailbox_limit);
  const admin = admins[0];
  return Response.json({
    success: true,
    company: {
      ...presentCompany(company),
      admin: admin
        ? {
            userId: admin.id,
            name: admin.name,
            email: admin.email,
            phone: admin.phone ?? null,
            lastLoginAt: iso(admin.last_login_at as Date | null),
            createdAt: iso(admin.created_at as Date),
          }
        : null,
      usage: {
        mailboxesUsed: mailboxes.length,
        mailboxesAllowed: num(company.mailbox_limit),
        storageUsedBytes: usedBytes,
        storageUsedGb: gb(usedBytes),
        storageAllocatedGb: allocatedGb,
      },
      domains: domains.map((row) => {
        const dns = parseJsonColumn<Record<string, unknown> | null>(row.dns_json, null);
        return {
          domainId: row.id,
          domain: row.domain,
          verified: Boolean(row.verified),
          verifiedAt: iso(row.verified_at as Date | null),
          createdAt: iso(row.created_at as Date),
          records: dns ? [dns.mx, dns.spf, dns.dkim, dns.dmarc].filter(Boolean) : [],
        };
      }),
      mailboxes: mailboxes.map((row) => ({
        mailboxId: row.id,
        email: row.email,
        name: row.user_name ?? null,
        status: row.status,
        usedBytes: bytesOf(row),
        usedGb: gb(bytesOf(row)),
        storageGb: row.storage_gb ?? company.storage_gb ?? null,
        lastLoginAt: iso(row.last_login_at as Date | null),
        createdAt: iso(row.created_at as Date),
      })),
      payments: payments.map((row) => presentPayment(row, true)),
      recentActivity: activity.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        actorEmail: row.actor_email ?? null,
        createdAt: iso(row.created_at as Date),
      })),
    },
  });
}

/* ----------------------------------------------------------- POST /companies */

function temporaryPassword() {
  return `${randomBytes(6).toString("base64url")}Aa1`;
}

function renewalFrom(start: Date, cycle: "monthly" | "annual") {
  const date = new Date(start);
  if (cycle === "annual") date.setFullYear(date.getFullYear() + 1);
  else date.setMonth(date.getMonth() + 1);
  return day(date);
}

/** Creates a company, its active subscription, and its Company Admin login, without a payment (manual onboarding). */
export async function createCompany(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const companyName = text(body.companyName ?? body.name, 120).replace(/\s+/g, " ");
  const adminName = text(body.adminName, 80).replace(/\s+/g, " ");
  const adminEmail = text(body.adminEmail, 160).toLowerCase();
  const planId = text(body.planId, 40);
  const cycleInput = text(body.billingCycle, 20).toLowerCase() || "monthly";
  if (companyName.length < 2) return fail(400, "companyName is required");
  if (adminName.length < 2) return fail(400, "adminName is required");
  if (!validEmail(adminEmail)) return fail(400, "adminEmail must be a valid email");
  if (!planId) return fail(400, "planId is required");
  if (cycleInput !== "monthly" && cycleInput !== "annual") return fail(400, "billingCycle must be monthly or annual");
  const cycle = cycleInput as "monthly" | "annual";

  await prepareCatalog();
  await prepareOnboarding();
  const pool = getPool();
  const [plans] = await pool.query<Row[]>("SELECT * FROM plans WHERE id = ? AND status = 'active' LIMIT 1", [planId]);
  const plan = plans[0];
  if (!plan) return fail(404, "Active plan not found");
  const [users] = await pool.query<Row[]>("SELECT id FROM users WHERE email = ? LIMIT 1", [adminEmail]);
  if (users.length > 0) return fail(409, "An account with this admin email already exists");
  const [owned] = await pool.query<Row[]>("SELECT id FROM companies WHERE admin_email = ? LIMIT 1", [adminEmail]);
  if (owned.length > 0) return fail(409, "A company with this admin email already exists");

  const now = new Date();
  const companyId = newId("cmp");
  const userId = newId("usr");
  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);
  const amount = cycle === "annual" ? num(plan.annual_price) : num(plan.monthly_price);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `INSERT INTO companies
        (id, name, status, admin_email, plan_id, plan_name, subscription_status, billing_cycle, mailbox_limit, storage_gb,
         amount, currency, renewal_date, payment_id, created_at, updated_at)
       VALUES (?, ?, 'active', ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        companyId,
        companyName,
        adminEmail,
        plan.id,
        plan.name,
        cycle,
        num(plan.mailbox_limit),
        num(plan.storage_gb),
        amount,
        plan.currency ?? "INR",
        renewalFrom(now, cycle),
        now,
        now,
      ],
    );
    await connection.query(
      "INSERT INTO users (id, name, email, password_hash, role, company_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'company_admin', ?, ?, ?)",
      [userId, adminName, adminEmail, passwordHash, companyId, now, now],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  await audit(request, {
    userId: session.user.id,
    companyId,
    action: "company.create",
    entityType: "company",
    entityId: companyId,
    newValues: { companyName, adminEmail, planId: plan.id, billingCycle: cycle },
  });
  const [created] = await pool.query<(RowDataPacket & CompanyRecord)[]>("SELECT * FROM companies WHERE id = ? LIMIT 1", [companyId]);
  return Response.json(
    {
      success: true,
      message: "Company created",
      company: presentCompany(created[0]),
      admin: { userId, name: adminName, email: adminEmail, role: "company_admin" },
      temporaryPassword: password,
    },
    { status: 201 },
  );
}

/* ------------------------------------------------- GET /domains, /mailboxes */

export async function listDomains(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  await preparePanelTables();
  const { limit, offset, params } = paging(request);
  const where: string[] = [];
  const values: unknown[] = [];
  const companyId = text(params.get("companyId"), 40);
  const verified = params.get("verified");
  const q = text(params.get("q"), 160).toLowerCase();
  if (companyId) {
    where.push("d.company_id = ?");
    values.push(companyId);
  }
  if (verified === "true" || verified === "false") {
    where.push("d.verified = ?");
    values.push(verified === "true" ? 1 : 0);
  }
  if (q) {
    where.push("d.domain LIKE ?");
    values.push(`%${q}%`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pool = getPool();
  const [count] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM domains d ${clause}`, values);
  const [rows] = await pool.query<Row[]>(
    `SELECT d.id, d.company_id, d.domain, d.verified, d.verified_at, d.created_at, c.name AS company_name, c.status AS company_status,
            (SELECT COUNT(*) FROM mailboxes m WHERE m.company_id = d.company_id AND m.email LIKE CONCAT('%@', d.domain)) AS mailbox_count
     FROM domains d LEFT JOIN companies c ON c.id = d.company_id
     ${clause} ORDER BY d.created_at DESC LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );
  return Response.json({
    success: true,
    total: num(count[0]?.n),
    limit,
    offset,
    domains: rows.map((row) => ({
      domainId: row.id,
      domain: row.domain,
      verified: Boolean(row.verified),
      verifiedAt: iso(row.verified_at as Date | null),
      createdAt: iso(row.created_at as Date),
      companyId: row.company_id,
      companyName: row.company_name ?? null,
      companyStatus: row.company_status ?? null,
      mailboxCount: num(row.mailbox_count),
    })),
  });
}

export async function listMailboxes(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  await preparePanelTables();
  const { limit, offset, params } = paging(request);
  const where: string[] = [];
  const values: unknown[] = [];
  const companyId = text(params.get("companyId"), 40);
  const status = params.get("status");
  const q = text(params.get("q"), 160).toLowerCase();
  if (companyId) {
    where.push("m.company_id = ?");
    values.push(companyId);
  }
  if (status === "active" || status === "suspended") {
    where.push("m.status = ?");
    values.push(status);
  }
  if (q) {
    where.push("m.email LIKE ?");
    values.push(`%${q}%`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pool = getPool();
  const [count] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM mailboxes m ${clause}`, values);
  const [rows] = await pool.query<Row[]>(
    `SELECT m.id, m.company_id, m.email, m.status, m.used_gb, m.used_bytes, m.storage_gb, m.created_at,
            c.name AS company_name, c.storage_gb AS company_storage_gb, u.name AS user_name, u.last_login_at
     FROM mailboxes m
     LEFT JOIN companies c ON c.id = m.company_id
     LEFT JOIN users u ON u.email = m.email AND u.role = 'employee'
     ${clause} ORDER BY m.created_at DESC LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );
  return Response.json({
    success: true,
    total: num(count[0]?.n),
    limit,
    offset,
    mailboxes: rows.map((row) => ({
      mailboxId: row.id,
      email: row.email,
      name: row.user_name ?? null,
      status: row.status,
      usedBytes: bytesOf(row),
      usedGb: gb(bytesOf(row)),
      storageGb: row.storage_gb ?? row.company_storage_gb ?? null,
      companyId: row.company_id,
      companyName: row.company_name ?? null,
      lastLoginAt: iso(row.last_login_at as Date | null),
      createdAt: iso(row.created_at as Date),
    })),
  });
}

/* ------------------------------------------------------------- GET /billing */

export async function billing(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  await preparePayments();
  const { limit, offset, params } = paging(request);
  const where: string[] = [];
  const values: unknown[] = [];
  const status = params.get("status");
  const companyId = text(params.get("companyId"), 40);
  const q = text(params.get("q"), 160).toLowerCase();
  if (status === "paid" || status === "pending_payment" || status === "failed") {
    where.push("o.status = ?");
    values.push(status);
  }
  if (companyId) {
    where.push("COALESCE(r.company_id, c.id) = ?");
    values.push(companyId);
  }
  if (q) {
    where.push("(o.company_name LIKE ? OR o.company_domain LIKE ? OR o.admin_email LIKE ? OR o.id LIKE ?)");
    values.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pool = getPool();
  const [count] = await pool.query<Row[]>(
    `SELECT COUNT(*) AS n FROM orders o LEFT JOIN onboarding_records r ON r.payment_id = o.id LEFT JOIN companies c ON c.payment_id = o.id ${clause}`,
    values,
  );
  const [rows] = await pool.query<Row[]>(`${PAYMENTS_SQL} ${clause} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`, [...values, limit, offset]);
  const [totals] = await pool.query<Row[]>(
    "SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS paise FROM orders GROUP BY status",
  );
  const byStatus = Object.fromEntries(totals.map((row) => [String(row.status), { count: num(row.n), amount: num(row.paise) / 100 }]));
  return Response.json({
    success: true,
    summary: {
      currency: "INR",
      paidRevenue: byStatus.paid?.amount ?? 0,
      paidCount: byStatus.paid?.count ?? 0,
      pendingCount: byStatus.pending_payment?.count ?? 0,
      failedCount: byStatus.failed?.count ?? 0,
    },
    total: num(count[0]?.n),
    limit,
    offset,
    payments: rows.map((row) => presentPayment(row, true)),
  });
}

/* ---------------------------------------------------------- GET /audit-logs */

export async function auditLogs(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  await prepareAudit();
  const { limit, offset, params } = paging(request, 50, 500);
  const where: string[] = [];
  const values: unknown[] = [];
  const companyId = text(params.get("companyId"), 40);
  const userId = text(params.get("userId"), 40);
  const action = text(params.get("action"), 100);
  const from = params.get("from");
  const to = params.get("to");
  if (companyId) {
    where.push("a.company_id = ?");
    values.push(companyId);
  }
  if (userId) {
    where.push("a.user_id = ?");
    values.push(userId);
  }
  if (action) {
    where.push("a.action LIKE ?");
    values.push(`${action.replace(/[%_]/g, "")}%`);
  }
  for (const [value, op] of [
    [from, ">="],
    [to, "<="],
  ] as const) {
    if (!value) continue;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return fail(400, "from and to must be valid dates");
    where.push(`a.created_at ${op} ?`);
    values.push(date);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pool = getPool();
  const [count] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM audit_logs a ${clause}`, values);
  const [rows] = await pool.query<Row[]>(
    `SELECT a.*, u.name AS actor_name, u.email AS actor_email, u.role AS actor_role, c.name AS company_name
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     LEFT JOIN companies c ON c.id = a.company_id
     ${clause} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );
  return Response.json({
    success: true,
    total: num(count[0]?.n),
    limit,
    offset,
    logs: rows.map((row) => ({
      id: row.id,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id ?? null,
      actor: row.user_id ? { userId: row.user_id, name: row.actor_name ?? null, email: row.actor_email ?? null, role: row.actor_role ?? null } : null,
      companyId: row.company_id ?? null,
      companyName: row.company_name ?? null,
      oldValues: parseJsonColumn(row.old_values, null),
      newValues: parseJsonColumn(row.new_values, null),
      ipAddress: row.ip_address ?? null,
      userAgent: row.user_agent ?? null,
      createdAt: iso(row.created_at as Date),
    })),
  });
}

/* ------------------------------------------------------------- GET /reports */

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export async function reports(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  await preparePayments();
  const params = new URL(request.url).searchParams;
  const months = Math.min(Math.max(Number.parseInt(params.get("months") ?? "", 10) || 12, 1), 36);
  const start = new Date();
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  start.setMonth(start.getMonth() - (months - 1));
  const keys: string[] = [];
  for (let i = 0; i < months; i += 1) {
    const date = new Date(start);
    date.setMonth(start.getMonth() + i);
    keys.push(monthKey(date));
  }
  const pool = getPool();
  const [revenue] = await pool.query<Row[]>(
    `SELECT DATE_FORMAT(paid_at, '%Y-%m') AS month, COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS paise
     FROM orders WHERE status = 'paid' AND paid_at >= ? GROUP BY month`,
    [start],
  );
  const [signups] = await pool.query<Row[]>(
    "SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, COUNT(*) AS n FROM companies WHERE created_at >= ? GROUP BY month",
    [start],
  );
  const [before] = await pool.query<Row[]>(
    "SELECT COUNT(*) AS n FROM companies WHERE created_at < ? AND subscription_status = 'active' AND status = 'active'",
    [start],
  );
  const [activeByMonth] = await pool.query<Row[]>(
    `SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, COUNT(*) AS n FROM companies
     WHERE created_at >= ? AND subscription_status = 'active' AND status = 'active' GROUP BY month`,
    [start],
  );
  const [byPlan] = await pool.query<Row[]>(
    `SELECT COALESCE(plan_name, 'No plan') AS plan_name, COUNT(*) AS n FROM companies
     WHERE subscription_status = 'active' AND status = 'active' GROUP BY plan_name ORDER BY n DESC`,
  );
  const revenueMap = new Map(revenue.map((row) => [String(row.month), row]));
  const signupMap = new Map(signups.map((row) => [String(row.month), num(row.n)]));
  const activeMap = new Map(activeByMonth.map((row) => [String(row.month), num(row.n)]));
  let running = num(before[0]?.n);
  return Response.json({
    success: true,
    currency: "INR",
    months,
    revenue: keys.map((month) => ({
      month,
      amount: num(revenueMap.get(month)?.paise) / 100,
      payments: num(revenueMap.get(month)?.n),
    })),
    subscriptions: keys.map((month) => {
      running += activeMap.get(month) ?? 0;
      return { month, newCompanies: signupMap.get(month) ?? 0, activeSubscriptions: running };
    }),
    subscriptionsByPlan: byPlan.map((row) => ({ planName: row.plan_name, count: num(row.n) })),
    note: "activeSubscriptions counts companies that are active today, by the month they joined.",
  });
}

/* ------------------------------------------------------- GET/PUT /settings */

type SettingRule =
  | { kind: "string"; max: number; fallback: string }
  | { kind: "email"; fallback: string }
  | { kind: "boolean"; fallback: boolean }
  | { kind: "integer"; min: number; max: number; fallback: number }
  | { kind: "choice"; options: string[]; fallback: string };

export const PLATFORM_SETTINGS: Record<string, SettingRule> = {
  platformName: { kind: "string", max: 80, fallback: "SurfSync Mail" },
  supportEmail: { kind: "email", fallback: "" },
  salesEmail: { kind: "email", fallback: "" },
  billingEmail: { kind: "email", fallback: "" },
  defaultBillingCycle: { kind: "choice", options: ["monthly", "annual"], fallback: "monthly" },
  gracePeriodDays: { kind: "integer", min: 0, max: 90, fallback: 7 },
  maintenanceMode: { kind: "boolean", fallback: false },
  maintenanceMessage: { kind: "string", max: 300, fallback: "" },
};

function checkSetting(rule: SettingRule, value: unknown): { ok: true; value: unknown } | { ok: false } {
  switch (rule.kind) {
    case "string":
      return typeof value === "string" && value.trim().length <= rule.max ? { ok: true, value: value.trim() } : { ok: false };
    case "email": {
      if (typeof value !== "string") return { ok: false };
      const email = value.trim().toLowerCase();
      return email === "" || validEmail(email) ? { ok: true, value: email } : { ok: false };
    }
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : { ok: false };
    case "integer":
      return Number.isInteger(value) && (value as number) >= rule.min && (value as number) <= rule.max ? { ok: true, value } : { ok: false };
    case "choice":
      return typeof value === "string" && rule.options.includes(value) ? { ok: true, value } : { ok: false };
  }
}

export async function readPlatformSettings() {
  await preparePanelTables();
  const [rows] = await getPool().query<Row[]>("SELECT setting_key, setting_value, updated_at FROM platform_settings");
  const stored = new Map(rows.map((row) => [String(row.setting_key), row]));
  const settings: Record<string, unknown> = {};
  let updatedAt: string | null = null;
  for (const [key, rule] of Object.entries(PLATFORM_SETTINGS)) {
    const row = stored.get(key);
    const value = row ? parseJsonColumn<unknown>(row.setting_value, rule.fallback) : rule.fallback;
    settings[key] = checkSetting(rule, value).ok ? value : rule.fallback;
    const when = iso(row?.updated_at as Date | undefined);
    if (when && (!updatedAt || when > updatedAt)) updatedAt = when;
  }
  return { settings, updatedAt };
}

export async function getSettings(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  const { settings, updatedAt } = await readPlatformSettings();
  return Response.json({ success: true, settings, updatedAt });
}

export async function putSettings(request: Request) {
  const session = await requireSuperAdmin(request);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const input: JsonBody = (parsed.body.settings && typeof parsed.body.settings === "object" ? parsed.body.settings : parsed.body) as JsonBody;
  const entries = Object.entries(input);
  if (!entries.length) return fail(400, "Send at least one setting");
  const clean: [string, unknown][] = [];
  for (const [key, value] of entries) {
    const rule = PLATFORM_SETTINGS[key];
    if (!rule) return fail(400, `Unknown setting: ${key}`, { allowed: Object.keys(PLATFORM_SETTINGS) });
    const checked = checkSetting(rule, value);
    if (!checked.ok) return fail(400, `Invalid value for ${key}`);
    clean.push([key, checked.value]);
  }
  const before = await readPlatformSettings();
  const now = new Date();
  const pool = getPool();
  for (const [key, value] of clean) {
    await pool.query(
      `INSERT INTO platform_settings (setting_key, setting_value, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
      [key, JSON.stringify(value), session.user.id, now],
    );
  }
  await audit(request, {
    userId: session.user.id,
    companyId: null,
    action: "settings.update",
    entityType: "platform_settings",
    oldValues: Object.fromEntries(clean.map(([key]) => [key, before.settings[key]])),
    newValues: Object.fromEntries(clean),
  });
  const { settings, updatedAt } = await readPlatformSettings();
  return Response.json({ success: true, message: "Settings saved", settings, updatedAt });
}
