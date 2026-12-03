import type { RowDataPacket } from "mysql2";
import { audit } from "@/lib/audit";
import { checkPassword, hashPassword, signToken, validPassword } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { day, fail, iso, readJson, text, validPhone, type JsonBody } from "@/lib/http";
import { companyForUser, requireCompanyAdmin, requireSession, revokeToken, type CompanyRecord, type SessionUser } from "@/lib/session";
import { setAccountPassword, stalwartConfigured, StalwartError } from "@/lib/stalwart";

type MailboxRow = RowDataPacket & {
  id: string;
  email: string;
  status: string;
  used_gb: string | number;
  used_bytes: string | number | null;
  storage_gb: number | null;
  created_at: Date;
};

function presentUser(user: SessionUser) {
  return {
    userId: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone ?? null,
    lastLoginAt: iso(user.last_login_at),
    passwordChangedAt: iso(user.password_changed_at),
    createdAt: iso(user.created_at),
  };
}

export function presentCompanySummary(company: CompanyRecord | null) {
  if (!company) return null;
  return {
    companyId: company.id,
    name: company.name,
    status: company.status,
    adminEmail: company.admin_email,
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

/** GET /api/auth/me */
export async function me(request: Request) {
  const session = await requireSession(request, []);
  if ("error" in session) return session.error;
  const company = session.user.role === "super_admin" || session.user.role === "customer" ? null : await companyForUser(session.user);
  let mailbox: Record<string, unknown> | null = null;
  if (session.user.role === "employee" && company) {
    const [rows] = await getPool().query<MailboxRow[]>(
      "SELECT id, email, status, used_gb, used_bytes, storage_gb, created_at FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1",
      [company.id, session.user.email],
    );
    const row = rows[0];
    if (row) {
      const usedBytes = row.used_bytes === null ? Math.round(Number(row.used_gb || 0) * 1024 ** 3) : Number(row.used_bytes);
      mailbox = {
        email: row.email,
        status: row.status,
        usedBytes,
        storageGb: row.storage_gb ?? company.storage_gb ?? null,
        createdAt: iso(row.created_at),
      };
    }
  }
  return Response.json({
    success: true,
    user: presentUser(session.user),
    company: presentCompanySummary(company),
    mailbox,
    session: { expiresAt: new Date(session.token.exp * 1000).toISOString() },
  });
}

/** POST /api/auth/logout  body: { "allSessions"?: true } */
export async function logout(request: Request) {
  const session = await requireSession(request, []);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const everywhere = parsed.body.allSessions === true;
  if (everywhere) {
    await getPool().query("UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?", [new Date(), session.user.id]);
  } else {
    await revokeToken(session.raw, session.user.id, session.token.exp);
  }
  await audit(request, {
    userId: session.user.id,
    action: everywhere ? "auth.logout_all" : "auth.logout",
    entityType: "user",
    entityId: session.user.id,
  });
  return Response.json({ success: true, message: everywhere ? "Logged out of every session" : "Logged out" });
}

/** Shared by /api/auth/change-password and PUT /api/workspace/account. Returns a fresh token on success. */
async function applyPasswordChange(
  request: Request,
  user: SessionUser,
  body: JsonBody,
): Promise<{ error: Response } | { token: string }> {
  const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const next = body.newPassword;
  if (!current || typeof next !== "string") {
    return { error: fail(400, "currentPassword and newPassword are required") };
  }
  if (!validPassword(next)) {
    return { error: fail(400, "newPassword must be 8 to 72 characters and include a letter and a number") };
  }
  const pool = getPool();
  const [rows] = await pool.query<RowDataPacket[]>("SELECT password_hash, token_version FROM users WHERE id = ? LIMIT 1", [user.id]);
  const stored = rows[0];
  if (!stored || !(await checkPassword(current, String(stored.password_hash)))) {
    await audit(request, { userId: user.id, action: "auth.password_change_failed", entityType: "user", entityId: user.id });
    return { error: fail(400, "Current password is incorrect") };
  }
  if (await checkPassword(next, String(stored.password_hash))) {
    return { error: fail(400, "New password must be different from the current password") };
  }
  if (user.role === "employee" && stalwartConfigured()) {
    try {
      await setAccountPassword(user.email, next);
    } catch (error) {
      console.error("[stalwart]", error);
      const detail = error instanceof StalwartError ? error.message : "The mail server could not update the password";
      return { error: fail(502, `${detail}. Your password was not changed; try again in a moment.`) };
    }
  }
  const now = new Date();
  const version = Number(stored.token_version || 0) + 1;
  // Bumping token_version ends every other session; the caller gets a new token for this one.
  await pool.query(
    "UPDATE users SET password_hash = ?, token_version = ?, password_changed_at = ?, updated_at = ? WHERE id = ?",
    [await hashPassword(next), version, now, now, user.id],
  );
  await audit(request, { userId: user.id, action: "auth.password_change", entityType: "user", entityId: user.id });
  return { token: signToken({ id: user.id, email: user.email, role: user.role, token_version: version }) };
}

/** POST /api/auth/change-password  body: { currentPassword, newPassword } */
export async function changePassword(request: Request) {
  const session = await requireSession(request, []);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const result = await applyPasswordChange(request, session.user, parsed.body);
  if ("error" in result) return result.error;
  return Response.json({
    success: true,
    message: "Password updated. Other sessions have been logged out.",
    token: result.token,
  });
}

/** GET /api/workspace/account */
export async function workspaceAccount(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  return Response.json({
    success: true,
    profile: presentUser(context.user),
    company: presentCompanySummary(context.company),
    security: {
      lastLoginAt: iso(context.user.last_login_at),
      passwordChangedAt: iso(context.user.password_changed_at),
      sessionExpiresAt: new Date(context.token.exp * 1000).toISOString(),
      twoFactorEnabled: false,
    },
  });
}

/** PUT /api/workspace/account  body: { name?, phone?, currentPassword?, newPassword? } */
export async function updateWorkspaceAccount(request: Request) {
  const context = await requireCompanyAdmin(request, { active: false });
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 10_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const updates: string[] = [];
  const values: unknown[] = [];
  const changed: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = text(body.name, 120);
    if (name.length < 2) return fail(400, "name must be at least 2 characters");
    updates.push("name = ?");
    values.push(name);
    changed.name = name;
  }
  if (body.phone !== undefined) {
    const phone = text(body.phone, 20);
    if (phone && !validPhone(phone)) return fail(400, "phone must be a valid phone number");
    updates.push("phone = ?");
    values.push(phone || null);
    changed.phone = phone || null;
  }
  const wantsPassword = body.newPassword !== undefined || body.currentPassword !== undefined;
  if (!updates.length && !wantsPassword) return fail(400, "Send name, phone, or currentPassword and newPassword");

  let token: string | undefined;
  if (wantsPassword) {
    const result = await applyPasswordChange(request, context.user, body);
    if ("error" in result) return result.error;
    token = result.token;
  }
  if (updates.length) {
    await getPool().query(`UPDATE users SET ${updates.join(", ")}, updated_at = ? WHERE id = ?`, [...values, new Date(), context.user.id]);
    await audit(request, {
      userId: context.user.id,
      companyId: context.company.id,
      action: "account.update",
      entityType: "user",
      entityId: context.user.id,
      oldValues: { name: context.user.name, phone: context.user.phone },
      newValues: changed,
    });
  }
  const [rows] = await getPool().query<RowDataPacket[]>("SELECT name, phone FROM users WHERE id = ? LIMIT 1", [context.user.id]);
  return Response.json({
    success: true,
    message: token ? "Account updated. Other sessions have been logged out." : "Account updated",
    profile: { ...presentUser(context.user), name: rows[0]?.name ?? context.user.name, phone: rows[0]?.phone ?? null },
    ...(token ? { token } : {}),
  });
}
