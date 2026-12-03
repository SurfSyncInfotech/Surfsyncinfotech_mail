/**
 * Mailbox mail rules on the mail server: forwarding (set by the company admin) and the vacation
 * auto-reply (set by the employee) are written into ONE Sieve script per mailbox, because a
 * mailbox can have only one active script. The script is rebuilt from the database each time.
 */
import type { RowDataPacket } from "mysql2";
import { getPool } from "@/lib/db";
import { findAccount, jmapCall, stalwartConfigured, StalwartError, uploadBlob } from "@/lib/stalwart";

const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:sieve"];
const SCRIPT_NAME = "surfsync-rules";

export type Vacation = { enabled: boolean; subject: string; message: string; fromDate: string | null; toDate: string | null };
type Forward = { destination: string; keepCopy: boolean };

/** Sieve string literal (quotes and backslashes escaped; line breaks kept). */
function quote(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Builds the script text, or null when the mailbox has no rules. */
export function buildScript(forwards: Forward[], vacation: Vacation | null) {
  const needs = new Set<string>();
  const lines: string[] = [];
  if (vacation?.enabled && vacation.message.trim()) {
    needs.add("vacation");
    const reply = `vacation :days 1 :subject ${quote(vacation.subject || "Automatic reply")} ${quote(vacation.message)};`;
    const conditions: string[] = [];
    if (vacation.fromDate) conditions.push(`currentdate :value "ge" "date" ${quote(vacation.fromDate)}`);
    if (vacation.toDate) conditions.push(`currentdate :value "le" "date" ${quote(vacation.toDate)}`);
    if (conditions.length) {
      needs.add("date");
      needs.add("relational");
      lines.push(`if allof(${conditions.join(", ")}) {`, `  ${reply}`, "}");
    } else {
      lines.push(reply);
    }
  }
  if (forwards.length) {
    // Keep a copy unless every rule says not to.
    const keep = forwards.some((rule) => rule.keepCopy);
    if (keep) needs.add("copy");
    for (const rule of forwards) lines.push(`redirect${keep ? " :copy" : ""} ${quote(rule.destination)};`);
  }
  if (!lines.length) return null;
  const header = needs.size ? `require [${[...needs].map((item) => quote(item)).join(", ")}];\n` : "";
  return `${header}${lines.join("\n")}\n`;
}

/** Reads the mailbox's active forwarding rules and the owner's vacation setting from the database. */
async function rulesFromDatabase(mailboxEmail: string) {
  const pool = getPool();
  const [forwardRows] = await pool.query<RowDataPacket[]>(
    `SELECT f.destination_email, f.keep_copy FROM email_forwarding_rules f
     JOIN mailboxes m ON m.id = f.mailbox_id
     WHERE m.email = ? AND f.status = 'active' ORDER BY f.created_at ASC`,
    [mailboxEmail],
  );
  const [settingRows] = await pool.query<RowDataPacket[]>(
    `SELECT s.preferences FROM user_settings s JOIN users u ON u.id = s.user_id
     WHERE u.email = ? AND u.role = 'employee' LIMIT 1`,
    [mailboxEmail],
  );
  let vacation: Vacation | null = null;
  const raw = settingRows[0]?.preferences;
  try {
    const preferences = (typeof raw === "string" ? JSON.parse(raw) : raw) as { vacation?: Vacation } | null;
    vacation = preferences?.vacation ?? null;
  } catch {
    vacation = null;
  }
  return {
    forwards: forwardRows.map((row) => ({ destination: String(row.destination_email), keepCopy: Boolean(Number(row.keep_copy ?? 1)) })),
    vacation,
  };
}

/**
 * Pushes the mailbox's current rules to the mail server (no-op when the mail server is not connected
 * or the mailbox is not on it). Throws StalwartError if the mail server refuses.
 */
export async function syncMailRules(mailboxEmail: string, override?: { forwards?: Forward[]; vacation?: Vacation | null }) {
  if (!stalwartConfigured()) return "skipped" as const;
  const account = await findAccount(mailboxEmail);
  if (!account) return "missing" as const;
  const stored = await rulesFromDatabase(mailboxEmail);
  const forwards = override?.forwards ?? stored.forwards;
  const vacation = override && "vacation" in override ? (override.vacation ?? null) : stored.vacation;
  const script = buildScript(forwards, vacation);

  const [got] = await jmapCall(USING, [["SieveScript/get", { accountId: account.id, ids: null, properties: ["name", "isActive"] }, "g"]]);
  const existing = ((got.list as { id: string; name?: string }[]) ?? []).find((item) => item.name === SCRIPT_NAME);

  if (!script) {
    if (existing) {
      // Stalwart refuses to delete an active script, so deactivate it first, then delete it (one request, two steps).
      const [, result] = await jmapCall(USING, [
        ["SieveScript/set", { accountId: account.id, onSuccessDeactivateScript: true }, "d"],
        ["SieveScript/set", { accountId: account.id, destroy: [existing.id] }, "s"],
      ]);
      const refused = (result.notDestroyed as Record<string, { description?: string }> | undefined)?.[existing.id];
      if (refused) throw new StalwartError(`The mail server refused to remove the rules: ${refused.description ?? "unknown reason"}`);
    }
    return "cleared" as const;
  }

  const { blobId } = await uploadBlob(account.id, script, "application/sieve");
  const args = existing
    ? { update: { [existing.id]: { blobId } }, onSuccessActivateScript: existing.id }
    : { create: { s1: { name: SCRIPT_NAME, blobId } }, onSuccessActivateScript: "#s1" };
  const [result] = await jmapCall(USING, [["SieveScript/set", { accountId: account.id, ...args }, "s"]]);
  const refused = {
    ...((result.notCreated as Record<string, { description?: string; type?: string }>) ?? {}),
    ...((result.notUpdated as Record<string, { description?: string; type?: string }>) ?? {}),
  };
  const first = Object.values(refused)[0];
  if (first) throw new StalwartError(`The mail server refused the rules: ${first.description ?? first.type ?? "unknown reason"}`);
  return "updated" as const;
}
