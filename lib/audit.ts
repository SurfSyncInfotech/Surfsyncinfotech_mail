import type { RowDataPacket } from "mysql2";
import { getPool } from "@/lib/db";
import { newId } from "@/lib/http";
import { once } from "@/lib/schema-helpers";
import { readAuthToken } from "@/lib/token";

export type AuditEntry = {
  userId?: string | null;
  companyId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
};

// Same columns as database/schema.sql. When the table already exists (with its foreign keys) it is left as it is.
export const prepareAudit = once(async () => {
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      user_id VARCHAR(32) NULL,
      company_id VARCHAR(32) NULL,
      action VARCHAR(100) NOT NULL,
      entity_type VARCHAR(50) NOT NULL,
      entity_id VARCHAR(32) NULL,
      old_values JSON NULL,
      new_values JSON NULL,
      ip_address VARCHAR(45) NULL,
      user_agent VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL,
      KEY audit_user (user_id),
      KEY audit_company (company_id),
      KEY audit_date (created_at)
    )
  `);
});

function clientIp(request: Request | null) {
  const forwarded = request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const real = request?.headers.get("x-real-ip")?.trim();
  return (forwarded || real || "").slice(0, 45) || null;
}

/** For existing route handlers: logs a successful (status < 300) action by the token's user. */
export async function auditSuccess(
  request: Request,
  status: number,
  entry: Omit<AuditEntry, "userId">,
) {
  if (status >= 300) return;
  const token = readAuthToken(request.headers.get("authorization"));
  await audit(request, { ...entry, userId: token?.sub ?? null });
}

/**
 * Writes one activity row. Never throws: an audit failure must not undo or fail the action it records.
 * When companyId is omitted, the user's company is used.
 */
export async function audit(request: Request | null, entry: AuditEntry) {
  try {
    await prepareAudit();
    const pool = getPool();
    let companyId = entry.companyId;
    if (companyId === undefined && entry.userId) {
      const [rows] = await pool.query<RowDataPacket[]>("SELECT company_id FROM users WHERE id = ? LIMIT 1", [entry.userId]);
      companyId = (rows[0]?.company_id as string | null | undefined) ?? null;
    }
    await pool.query(
      `INSERT INTO audit_logs (id, user_id, company_id, action, entity_type, entity_id, old_values, new_values, ip_address, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId("aud"),
        entry.userId ?? null,
        companyId ?? null,
        entry.action.slice(0, 100),
        entry.entityType.slice(0, 50),
        entry.entityId ? entry.entityId.slice(0, 32) : null,
        entry.oldValues ? JSON.stringify(entry.oldValues) : null,
        entry.newValues ? JSON.stringify(entry.newValues) : null,
        clientIp(request),
        request?.headers.get("user-agent")?.slice(0, 500) ?? null,
        new Date(),
      ],
    );
  } catch (error) {
    console.error("Audit log write failed:", error);
  }
}
