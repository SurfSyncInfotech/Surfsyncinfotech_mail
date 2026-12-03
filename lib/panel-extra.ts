/**
 * Extra company-admin and super-admin endpoints:
 * forwarding rules, alias edit, domain removal, mailbox edit, company activity log, super admin profile.
 * With the mail server connected (STALWART_SYNC=on) every mail change is applied there first; if it
 * refuses, nothing is changed in our database.
 */
import { randomBytes } from "crypto";
import type { RowDataPacket } from "mysql2";
import { audit } from "@/lib/audit";
import { hashPassword } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { fail, iso, newId, paging, parseJsonColumn, readJson, text, validEmail, validPhone } from "@/lib/http";
import { syncMailRules } from "@/lib/mail-rules";
import { sendNotificationEmail } from "@/lib/notifications";
import { preparePanelTables } from "@/lib/schema-v2";
import { requireCompanyAdmin, requireSession } from "@/lib/session";
import {
  addAccountAlias,
  deleteDomainIfUnused,
  removeAccountAlias,
  setAccountDescription,
  setAccountQuota,
  setAccountSuspended,
  stalwartConfigured,
  StalwartError,
} from "@/lib/stalwart";

type Row = RowDataPacket & Record<string, unknown>;

const MAX_FORWARDS_PER_MAILBOX = 5;

function num(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mailServerFailure(error: unknown) {
  console.error("[stalwart]", error);
  const detail = error instanceof StalwartError ? error.message : "The mail server could not complete the change";
  return fail(502, `${detail}. Nothing was changed; try again in a moment.`);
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

/* ------------------------------------------------------ forwarding rules */

function presentForward(row: Row) {
  return {
    forwardingId: row.id,
    id: row.id,
    mailbox: row.mailbox_email,
    mailboxId: row.mailbox_id,
    destination: row.destination_email,
    keepCopy: Boolean(num(row.keep_copy ?? 1)),
    status: row.status,
    createdAt: iso(row.created_at as Date),
  };
}

const FORWARD_SELECT = `
  SELECT f.id, f.mailbox_id, f.destination_email, f.keep_copy, f.status, f.created_at, m.email AS mailbox_email
  FROM email_forwarding_rules f JOIN mailboxes m ON m.id = f.mailbox_id`;

/** GET /api/workspace/forwarding  (optional ?mailbox=priya@company.com) */
export async function listForwarding(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  await preparePanelTables();
  const mailbox = text(new URL(request.url).searchParams.get("mailbox"), 160).toLowerCase();
  const [rows] = await getPool().query<Row[]>(
    `${FORWARD_SELECT} WHERE m.company_id = ? ${mailbox ? "AND m.email = ?" : ""} ORDER BY m.email ASC, f.created_at ASC`,
    mailbox ? [context.company.id, mailbox] : [context.company.id],
  );
  return Response.json({ success: true, count: rows.length, forwarding: rows.map(presentForward) });
}

/** POST /api/workspace/forwarding  body: { "mailbox": "priya@company.com", "destination": "x@gmail.com", "keepCopy": true } */
export async function createForwarding(request: Request) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const mailbox = parseAddress(parsed.body.mailbox);
  const destination = text(parsed.body.destination, 160).toLowerCase();
  const keepCopy = parsed.body.keepCopy === undefined ? true : parsed.body.keepCopy === true;
  if (parsed.body.keepCopy !== undefined && typeof parsed.body.keepCopy !== "boolean") return fail(400, "keepCopy must be true or false");
  if (!mailbox) return fail(400, "mailbox must be one of this company's mailbox addresses");
  if (!validEmail(destination)) return fail(400, "destination must be a valid email address");
  if (destination === mailbox.email) return fail(400, "A mailbox cannot forward to itself");
  await preparePanelTables();
  const pool = getPool();
  const [boxes] = await pool.query<Row[]>("SELECT id, status FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1", [context.company.id, mailbox.email]);
  const box = boxes[0];
  if (!box) return fail(404, "Mailbox was not found for this company");
  if (box.status !== "active") return fail(409, "The mailbox is suspended");
  const [existing] = await pool.query<Row[]>("SELECT destination_email FROM email_forwarding_rules WHERE mailbox_id = ?", [box.id]);
  if (existing.some((row) => String(row.destination_email).toLowerCase() === destination)) return fail(409, "This forwarding already exists");
  if (existing.length >= MAX_FORWARDS_PER_MAILBOX) return fail(409, `A mailbox can forward to at most ${MAX_FORWARDS_PER_MAILBOX} addresses`);

  const id = newId("fwd");
  const now = new Date();
  await pool.query(
    `INSERT INTO email_forwarding_rules (id, domain_id, mailbox_id, source_pattern, destination_email, status, keep_copy, created_at, updated_at)
     VALUES (?, NULL, ?, ?, ?, 'active', ?, ?, ?)`,
    [id, box.id, mailbox.email, destination, keepCopy ? 1 : 0, now, now],
  );
  try {
    await syncMailRules(mailbox.email);
  } catch (error) {
    await pool.query("DELETE FROM email_forwarding_rules WHERE id = ?", [id]);
    return mailServerFailure(error);
  }
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "forwarding.create",
    entityType: "forwarding_rule",
    entityId: id,
    newValues: { mailbox: mailbox.email, destination, keepCopy },
  });
  const [rows] = await pool.query<Row[]>(`${FORWARD_SELECT} WHERE f.id = ? LIMIT 1`, [id]);
  return Response.json({ success: true, message: "Forwarding created", forwarding: presentForward(rows[0]) }, { status: 201 });
}

/** DELETE /api/workspace/forwarding/{id} */
export async function deleteForwarding(request: Request, forwardingId: string) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  await preparePanelTables();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>(`${FORWARD_SELECT} WHERE f.id = ? AND m.company_id = ? LIMIT 1`, [forwardingId.slice(0, 40), context.company.id]);
  const rule = rows[0];
  if (!rule) return fail(404, "Forwarding rule was not found for this company");
  await pool.query("DELETE FROM email_forwarding_rules WHERE id = ?", [rule.id]);
  try {
    await syncMailRules(String(rule.mailbox_email));
  } catch (error) {
    await pool.query(
      `INSERT INTO email_forwarding_rules (id, domain_id, mailbox_id, source_pattern, destination_email, status, keep_copy, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      [rule.id, rule.mailbox_id, rule.mailbox_email, rule.destination_email, rule.status, num(rule.keep_copy ?? 1), rule.created_at, new Date()],
    );
    return mailServerFailure(error);
  }
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "forwarding.delete",
    entityType: "forwarding_rule",
    entityId: String(rule.id),
    oldValues: { mailbox: rule.mailbox_email, destination: rule.destination_email },
  });
  return Response.json({ success: true, message: "Forwarding deleted", forwardingId: rule.id });
}

/* ------------------------------------------------------------- alias edit */

const ALIAS_SELECT = `
  SELECT a.id, a.alias_email, a.mailbox_id, a.status, a.created_at, m.email AS mailbox_email
  FROM mailbox_aliases a JOIN mailboxes m ON m.id = a.mailbox_id`;

/** PUT /api/workspace/aliases/{id}  body: { "alias"?: "new@company.com", "mailbox"?: "other@company.com" } */
export async function updateAlias(request: Request, aliasId: string) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  if (parsed.body.alias === undefined && parsed.body.mailbox === undefined) return fail(400, "Send alias, mailbox, or both");
  await preparePanelTables();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>(`${ALIAS_SELECT} WHERE a.id = ? AND m.company_id = ? LIMIT 1`, [aliasId.slice(0, 40), context.company.id]);
  const current = rows[0];
  if (!current) return fail(404, "Alias was not found for this company");

  const nextAlias = parsed.body.alias === undefined ? parseAddress(current.alias_email) : parseAddress(parsed.body.alias);
  const nextMailbox = parsed.body.mailbox === undefined ? parseAddress(current.mailbox_email) : parseAddress(parsed.body.mailbox);
  if (!nextAlias) return fail(400, "alias must be a valid address, for example sales@yourcompany.com");
  if (!nextMailbox) return fail(400, "mailbox must be one of this company's mailbox addresses");
  if (nextAlias.email === nextMailbox.email) return fail(400, "alias and mailbox must be different addresses");
  const changedAlias = nextAlias.email !== String(current.alias_email);
  const changedMailbox = nextMailbox.email !== String(current.mailbox_email);
  if (!changedAlias && !changedMailbox) return fail(400, "Nothing to change");

  if (changedAlias) {
    const [domains] = await pool.query<Row[]>("SELECT verified FROM domains WHERE company_id = ? AND domain = ? LIMIT 1", [context.company.id, nextAlias.domain]);
    if (!domains[0] || !domains[0].verified) return fail(409, "The alias domain must be a verified domain of this company");
    const [mailboxTaken] = await pool.query<Row[]>("SELECT id FROM mailboxes WHERE email = ? LIMIT 1", [nextAlias.email]);
    const [userTaken] = await pool.query<Row[]>("SELECT id FROM users WHERE email = ? LIMIT 1", [nextAlias.email]);
    const [aliasTaken] = await pool.query<Row[]>("SELECT id FROM mailbox_aliases WHERE alias_email = ? AND id <> ? LIMIT 1", [nextAlias.email, current.id]);
    if (mailboxTaken.length || userTaken.length || aliasTaken.length) return fail(409, "This address is already in use");
  }
  const [targets] = await pool.query<Row[]>("SELECT id, status FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1", [context.company.id, nextMailbox.email]);
  const target = targets[0];
  if (!target) return fail(404, "Mailbox was not found for this company");
  if (target.status !== "active") return fail(409, "The mailbox is suspended");

  if (stalwartConfigured()) {
    try {
      await removeAccountAlias(String(current.mailbox_email), String(current.alias_email));
      try {
        await addAccountAlias(nextMailbox.email, nextAlias.email);
      } catch (error) {
        // Put the old alias back so mail keeps arriving as before.
        await addAccountAlias(String(current.mailbox_email), String(current.alias_email)).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      return mailServerFailure(error);
    }
  }
  await pool.query("UPDATE mailbox_aliases SET alias_email = ?, mailbox_id = ?, updated_at = ? WHERE id = ?", [nextAlias.email, target.id, new Date(), current.id]);
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "alias.update",
    entityType: "mailbox_alias",
    entityId: String(current.id),
    oldValues: { alias: current.alias_email, mailbox: current.mailbox_email },
    newValues: { alias: nextAlias.email, mailbox: nextMailbox.email },
  });
  const [updated] = await pool.query<Row[]>(`${ALIAS_SELECT} WHERE a.id = ? LIMIT 1`, [current.id]);
  const row = updated[0];
  return Response.json({
    success: true,
    message: "Alias updated",
    alias: { aliasId: row.id, id: row.id, alias: row.alias_email, mailbox: row.mailbox_email, mailboxId: row.mailbox_id, status: row.status, createdAt: iso(row.created_at as Date) },
  });
}

/* --------------------------------------------------------- domain removal */

/** DELETE /api/domains  body: { "domain": "company.com" } — refused while mailboxes or aliases use it. */
export async function removeDomain(request: Request) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const domain = text(parsed.body.domain, 253).toLowerCase().replace(/\.$/, "");
  if (!domain) return fail(400, "domain is required");
  await preparePanelTables();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT id, domain, verified FROM domains WHERE company_id = ? AND domain = ? LIMIT 1", [context.company.id, domain]);
  const entry = rows[0];
  if (!entry) return fail(404, "Domain was not found for this company");
  const suffix = `%@${domain.replace(/[%_\\]/g, "\\$&")}`;
  const [mailboxes] = await pool.query<Row[]>("SELECT COUNT(*) AS n FROM mailboxes WHERE company_id = ? AND email LIKE ?", [context.company.id, suffix]);
  const [aliases] = await pool.query<Row[]>(
    "SELECT COUNT(*) AS n FROM mailbox_aliases a JOIN mailboxes m ON m.id = a.mailbox_id WHERE m.company_id = ? AND a.alias_email LIKE ?",
    [context.company.id, suffix],
  );
  if (num(mailboxes[0]?.n) > 0 || num(aliases[0]?.n) > 0) {
    return fail(409, "Delete this domain's mailboxes and aliases first", { mailboxes: num(mailboxes[0]?.n), aliases: num(aliases[0]?.n) });
  }
  let mailServer: string | undefined;
  if (stalwartConfigured()) {
    try {
      mailServer = await deleteDomainIfUnused(domain);
    } catch (error) {
      return mailServerFailure(error);
    }
  }
  await pool.query("DELETE FROM domains WHERE id = ?", [entry.id]);
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "domain.delete",
    entityType: "domain",
    entityId: String(entry.id),
    oldValues: { domain, verified: Boolean(entry.verified) },
  });
  return Response.json({
    success: true,
    message: "Domain removed",
    domain,
    ...(mailServer ? { mailServer: mailServer === "kept" ? "kept (other mail accounts still use it on the mail server)" : mailServer } : {}),
  });
}

/* ------------------------------------------------------------ mailbox edit */

/** POST /api/mailboxes/update  body: { "email": "priya@company.com", "name"?: "Priya Shah", "storageGb"?: 5, "status"?: "active" | "suspended" } */
export async function updateMailbox(request: Request) {
  const context = await requireCompanyAdmin(request, { active: true });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const email = parseAddress(body.email);
  if (!email) return fail(400, "email must be one of this company's mailbox addresses");
  if (body.name === undefined && body.storageGb === undefined && body.status === undefined) return fail(400, "Send name, storageGb, or status");
  const name = body.name === undefined ? undefined : text(body.name, 120).replace(/\s+/g, " ");
  if (name !== undefined && name.length < 2) return fail(400, "name must be at least 2 characters");
  const planGb = num(context.company.storage_gb);
  let storageGb: number | undefined;
  if (body.storageGb !== undefined) {
    storageGb = Number(body.storageGb);
    if (!Number.isInteger(storageGb) || storageGb < 1) return fail(400, "storageGb must be a whole number of at least 1");
    if (planGb > 0 && storageGb > planGb) return fail(400, `storageGb can be at most ${planGb} on this plan`);
  }
  const status = body.status === undefined ? undefined : text(body.status, 20).toLowerCase();
  if (status !== undefined && status !== "active" && status !== "suspended") return fail(400, "status must be active or suspended");

  await preparePanelTables();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT id, email, status, storage_gb, used_bytes, used_gb FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1", [
    context.company.id,
    email.email,
  ]);
  const mailbox = rows[0];
  if (!mailbox) return fail(404, "Mailbox was not found for this company");
  if (storageGb !== undefined) {
    const used = mailbox.used_bytes !== null && mailbox.used_bytes !== undefined ? num(mailbox.used_bytes) : num(mailbox.used_gb) * 1024 ** 3;
    if (used > storageGb * 1024 ** 3) return fail(409, "The mailbox already uses more than that storage");
  }

  if (stalwartConfigured()) {
    try {
      if (name !== undefined) await setAccountDescription(email.email, name);
      if (storageGb !== undefined) await setAccountQuota(email.email, storageGb * 1024 ** 3);
      if (status !== undefined && status !== mailbox.status) await setAccountSuspended(email.email, status === "suspended");
    } catch (error) {
      return mailServerFailure(error);
    }
  }
  const now = new Date();
  if (storageGb !== undefined || status !== undefined) {
    await pool.query("UPDATE mailboxes SET storage_gb = ?, status = ? WHERE id = ?", [
      storageGb ?? mailbox.storage_gb ?? null,
      status ?? mailbox.status,
      mailbox.id,
    ]);
  }
  if (name !== undefined) {
    await pool.query("UPDATE users SET name = ?, updated_at = ? WHERE email = ? AND role = 'employee' AND company_id = ?", [name, now, email.email, context.company.id]);
  }
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "mailbox.update",
    entityType: "mailbox",
    entityId: String(mailbox.id),
    oldValues: { storageGb: mailbox.storage_gb ?? null, status: mailbox.status },
    newValues: { ...(name !== undefined ? { name } : {}), ...(storageGb !== undefined ? { storageGb } : {}), ...(status !== undefined ? { status } : {}) },
  });
  const [after] = await pool.query<Row[]>(
    `SELECT m.email, m.status, m.storage_gb, u.name FROM mailboxes m
     LEFT JOIN users u ON u.email = m.email AND u.role = 'employee' AND u.company_id = m.company_id WHERE m.id = ? LIMIT 1`,
    [mailbox.id],
  );
  const row = after[0];
  return Response.json({
    success: true,
    message: "Mailbox updated",
    mailbox: { email: row.email, name: row.name ?? null, status: row.status, storageGb: row.storage_gb ?? planGb },
  });
}

/* ---------------------------------------------------------- activity log */

/** GET /api/workspace/activity?limit=50&offset=0&action=mailbox.&from=ISO&to=ISO */
export async function workspaceActivity(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  const { limit, offset, params } = paging(request, 50, 200);
  const where = ["a.company_id = ?"];
  const values: unknown[] = [context.company.id];
  const action = text(params.get("action"), 100);
  if (action) {
    where.push("a.action LIKE ?");
    values.push(`${action.replace(/[%_]/g, "")}%`);
  }
  for (const [value, op] of [
    [params.get("from"), ">="],
    [params.get("to"), "<="],
  ] as const) {
    if (!value) continue;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return fail(400, "from and to must be valid dates");
    where.push(`a.created_at ${op} ?`);
    values.push(date);
  }
  const pool = getPool();
  const clause = `WHERE ${where.join(" AND ")}`;
  try {
    const [count] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM audit_logs a ${clause}`, values);
    const [rows] = await pool.query<Row[]>(
      `SELECT a.*, u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       ${clause} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      [...values, limit, offset],
    );
    return Response.json({
      success: true,
      total: num(count[0]?.n),
      limit,
      offset,
      activity: rows.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id ?? null,
        actor: row.user_id ? { userId: row.user_id, name: row.actor_name ?? null, email: row.actor_email ?? null, role: row.actor_role ?? null } : null,
        oldValues: parseJsonColumn(row.old_values, null),
        newValues: parseJsonColumn(row.new_values, null),
        createdAt: iso(row.created_at as Date),
      })),
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_NO_SUCH_TABLE") return Response.json({ success: true, total: 0, limit, offset, activity: [] });
    throw error;
  }
}

/* ------------------------------------------------------ super admin profile */

/** PUT /api/admin/profile  body: { "name"?: "SurfSync Admin", "phone"?: "+91 98765 43210" } */
export async function updateAdminProfile(request: Request) {
  const session = await requireSession(request, ["super_admin"]);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  if (body.email !== undefined) return fail(400, "The Super Admin email cannot be changed here");
  if (body.name === undefined && body.phone === undefined) return fail(400, "Send name, phone, or both");
  const name = body.name === undefined ? undefined : text(body.name, 120).replace(/\s+/g, " ");
  if (name !== undefined && name.length < 2) return fail(400, "name must be at least 2 characters");
  const phone = body.phone === undefined ? undefined : body.phone === null ? null : text(body.phone, 20);
  if (typeof phone === "string" && phone && !validPhone(phone)) return fail(400, "phone must be a valid phone number");
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT id, name, phone FROM users WHERE id = ? LIMIT 1", [session.user.id]);
  const current = rows[0];
  if (!current) return fail(404, "Account was not found");
  await pool.query("UPDATE users SET name = ?, phone = ?, updated_at = ? WHERE id = ?", [
    name ?? current.name,
    phone === undefined ? (current.phone ?? null) : phone || null,
    new Date(),
    current.id,
  ]);
  await audit(request, {
    userId: session.user.id,
    companyId: null,
    action: "admin.profile_update",
    entityType: "user",
    entityId: session.user.id,
    oldValues: { name: current.name, phone: current.phone ?? null },
    newValues: { ...(name !== undefined ? { name } : {}), ...(phone !== undefined ? { phone } : {}) },
  });
  const [after] = await pool.query<Row[]>("SELECT id, name, email, phone, role FROM users WHERE id = ? LIMIT 1", [current.id]);
  const user = after[0];
  return Response.json({
    success: true,
    message: "Profile updated",
    profile: { userId: user.id, name: user.name, email: user.email, phone: user.phone ?? null, role: user.role },
  });
}


/* ------------------------------------------- super admin: reset a company admin's password */

/**
 * POST /api/admin/companies/{id}/reset-admin-password  body (optional): { "sendEmail": true }
 * Super admin only. Creates a new temporary password for that company's admin login, shows it ONCE in the response,
 * and ends every session that admin has open. The password is never logged or stored in the audit log.
 * With "sendEmail": true it is also emailed to the admin (needs NOTIFY_FROM_MAILBOX and the mail server).
 */
export async function resetCompanyAdminPassword(request: Request, companyId: string) {
  const session = await requireSession(request, ["super_admin"]);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 5_000);
  if ("error" in parsed) return parsed.error;
  if (parsed.body.sendEmail !== undefined && typeof parsed.body.sendEmail !== "boolean") return fail(400, "sendEmail must be true or false");
  const pool = getPool();
  const [companies] = await pool.query<Row[]>("SELECT id, name, admin_email FROM companies WHERE id = ? LIMIT 1", [companyId.slice(0, 40)]);
  const company = companies[0];
  if (!company) return fail(404, "Company was not found");
  const [byCompany] = await pool.query<Row[]>("SELECT id, name, email FROM users WHERE company_id = ? AND role = 'company_admin' ORDER BY created_at ASC LIMIT 1", [company.id]);
  const [byEmail] = byCompany[0] ? [[] as Row[]] : await pool.query<Row[]>("SELECT id, name, email FROM users WHERE email = ? AND role = 'company_admin' LIMIT 1", [String(company.admin_email ?? "").toLowerCase()]);
  const admin = byCompany[0] ?? byEmail[0];
  if (!admin) return fail(404, "This company has no company admin login");
  const password = `${randomBytes(6).toString("base64url")}Aa1`;
  const now = new Date();
  await pool.query(
    "UPDATE users SET password_hash = ?, token_version = token_version + 1, password_changed_at = ?, updated_at = ? WHERE id = ?",
    [await hashPassword(password), now, now, admin.id],
  );
  let emailSent = false;
  if (parsed.body.sendEmail === true) {
    const panel = (process.env.PANEL_URL ?? "https://mailapp.surfsyncinfotech.in").replace(/\/+$/, "");
    emailSent = await sendNotificationEmail(
      [String(admin.email)],
      "Your SurfSync Mail password was reset",
      [
        `Hello ${String(admin.name ?? "").trim() || "there"},`,
        "",
        `The password for your SurfSync Mail Company Admin login (${String(company.name)}) was reset by our team.`,
        "",
        `Sign in: ${panel}/company/login`,
        `Email: ${String(admin.email)}`,
        `Temporary password: ${password}`,
        "Please change this password after you sign in.",
        "",
        "SurfSync Mail",
      ].join("\n"),
    );
  }
  await audit(request, {
    userId: session.user.id,
    companyId: String(company.id),
    action: "company.admin_password_reset",
    entityType: "user",
    entityId: String(admin.id),
    newValues: { adminEmail: String(admin.email), emailSent },
  });
  return Response.json(
    {
      success: true,
      message: "Company admin password reset. Share the temporary password now; it is not shown again.",
      company: { companyId: company.id, name: company.name },
      admin: { userId: admin.id, name: admin.name, email: admin.email },
      temporaryPassword: password,
      emailSent,
      note: "All of this admin's open sessions were ended.",
    },
    { headers: { "cache-control": "no-store" } },
  );
}
