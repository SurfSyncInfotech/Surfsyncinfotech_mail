import { createHash } from "crypto";
import type { RowDataPacket } from "mysql2";
import { authConfigured, prepareAuth, type AuthRole } from "@/lib/auth";
import { prepareCompanies } from "@/lib/companies";
import { getPool } from "@/lib/db";
import { fail } from "@/lib/http";
import { readAuthToken, type AuthToken } from "@/lib/token";

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: AuthRole;
  company_id: string | null;
  token_version: number;
  phone: string | null;
  last_login_at: Date | null;
  password_changed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type CompanyRecord = {
  id: string;
  name: string;
  status: "active" | "suspended";
  admin_email: string;
  plan_id?: string | null;
  plan_name: string | null;
  subscription_status: string | null;
  billing_cycle: string | null;
  mailbox_limit: number | null;
  storage_gb: number | null;
  amount?: string | number | null;
  currency?: string | null;
  renewal_date: Date | string | null;
  payment_id: string | null;
  created_at: Date;
  updated_at: Date;
};

type UserRow = RowDataPacket & SessionUser;
type CompanyRow = RowDataPacket & CompanyRecord;

export type Session = { token: AuthToken; raw: string; user: SessionUser };

export function tokenHash(raw: string) {
  return createHash("sha256").update(raw).digest("hex");
}

function rawToken(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

async function activeUser(token: AuthToken, raw: string) {
  await prepareAuth();
  const pool = getPool();
  const [rows] = await pool.query<UserRow[]>(
    `SELECT id, name, email, role, company_id, token_version, phone, last_login_at, password_changed_at, created_at, updated_at
     FROM users WHERE id = ? LIMIT 1`,
    [token.sub],
  );
  const user = rows[0];
  if (!user || user.role !== token.role || user.email !== token.email) return null;
  if (Number(token.ver ?? 0) !== Number(user.token_version ?? 0)) return null;
  if (raw) {
    const [revoked] = await pool.query<RowDataPacket[]>("SELECT token_hash FROM revoked_tokens WHERE token_hash = ? LIMIT 1", [tokenHash(raw)]);
    if (revoked.length > 0) return null;
  }
  return user;
}

/** For older handlers that already read the token themselves: checks logout, password change, and account removal. */
export async function sessionActive(token: AuthToken, request: Request) {
  return Boolean(await activeUser(token, rawToken(request)));
}

export async function requireSession(request: Request, roles: AuthRole[]): Promise<Session | { error: Response }> {
  if (!authConfigured()) return { error: fail(503, "Auth is not configured.") };
  const token = readAuthToken(request.headers.get("authorization"));
  if (!token) return { error: fail(401, "A valid login token is required") };
  const raw = rawToken(request);
  const user = await activeUser(token, raw);
  if (!user) return { error: fail(401, "This session has ended. Log in again.") };
  if (roles.length > 0 && !roles.includes(user.role)) return { error: fail(403, "This account cannot use this endpoint") };
  return { token, raw, user };
}

export async function revokeToken(raw: string, userId: string, expSeconds: number) {
  const pool = getPool();
  const now = new Date();
  await pool.query("DELETE FROM revoked_tokens WHERE expires_at < ?", [now]);
  await pool.query("INSERT IGNORE INTO revoked_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)", [
    tokenHash(raw),
    userId,
    new Date(expSeconds * 1000),
    now,
  ]);
}

/** The company a user belongs to. Company admins created before users.company_id existed are found by admin_email. */
export async function companyForUser(user: SessionUser) {
  await prepareCompanies();
  const pool = getPool();
  if (user.company_id) {
    const [rows] = await pool.query<CompanyRow[]>("SELECT * FROM companies WHERE id = ? LIMIT 1", [user.company_id]);
    if (rows[0]) return rows[0] as CompanyRecord;
  }
  if (user.role === "company_admin") {
    const [rows] = await pool.query<CompanyRow[]>("SELECT * FROM companies WHERE admin_email = ? LIMIT 1", [user.email]);
    if (rows[0]) return rows[0] as CompanyRecord;
  }
  return null;
}

export async function requireCompanyAdmin(request: Request, options: { active: boolean }) {
  const session = await requireSession(request, ["company_admin"]);
  if ("error" in session) return session;
  const company = await companyForUser(session.user);
  if (!company) return { error: fail(404, "Company was not found") };
  if (options.active && company.status !== "active") return { error: fail(409, "This company is suspended") };
  return { ...session, company };
}
