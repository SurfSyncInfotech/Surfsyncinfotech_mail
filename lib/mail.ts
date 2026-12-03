import { randomBytes } from "crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { prepareAuth } from "@/lib/auth";
import { prepareCompanies } from "@/lib/companies";
import { getPool } from "@/lib/db";
import { addColumnIfMissing } from "@/lib/schema-helpers";
import { getStalwartSmtpConfig, sendStalwartSmtpEmail, type StalwartSmtpConfig } from "@/lib/stalwart-smtp";
import { sessionActive } from "@/lib/session";
import { stalwartConfigured, StalwartError } from "@/lib/stalwart";
import {
  downloadAttachment,
  isCustomFolder,
  listMessages,
  MailboxNotLinkedError,
  readMessage,
  saveDraft,
  sendMessage,
  uploadAttachment,
  type FolderRef,
  type Outgoing,
} from "@/lib/stalwart-mail";
import { readAuthToken } from "@/lib/token";

const FOLDERS = ["inbox", "sent", "drafts", "trash", "spam"] as const;
type Folder = (typeof FOLDERS)[number];

type CompanyRow = RowDataPacket & { id: string; status: "active" | "suspended"; storage_gb: number | null; mailbox_limit: number | null };
type UserRow = RowDataPacket & { email: string; company_id: string | null };
type MailboxRow = RowDataPacket & {
  id: string;
  company_id: string;
  email: string;
  status: "active" | "suspended";
  used_gb: string | number;
  used_bytes: string | number | null;
  storage_gb: number | null;
};
type MessageRow = RowDataPacket & {
  id: string;
  mailbox: string;
  folder: Folder;
  from_email: string;
  to_email: string;
  subject: string;
  body: string;
  created_at: Date;
  is_read?: number | null;
  is_starred?: number | null;
  is_important?: number | null;
  labels?: string | string[] | null;
};

const sends = new Map<string, number[]>();
let ready: Promise<void> | null = null;

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function bytesOf(mailbox: MailboxRow) {
  if (mailbox.used_bytes !== null && mailbox.used_bytes !== undefined) return Number(mailbox.used_bytes);
  return Math.round(Number(mailbox.used_gb || 0) * 1024 ** 3);
}

function present(row: MessageRow, includeBody: boolean) {
  const view: Record<string, unknown> = {
    messageId: row.id,
    folder: row.folder,
    from: row.from_email,
    to: row.to_email,
    subject: row.subject,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    isRead: Boolean(row.is_read),
    isStarred: Boolean(row.is_starred),
    isImportant: Boolean(row.is_important),
    labels: messageLabels(row.labels),
  };
  if (includeBody) view.body = row.body;
  return view;
}

async function ensureMail() {
  await prepareAuth();
  await prepareCompanies();
  const pool = getPool();
  const [usedBytes] = await pool.query<RowDataPacket[]>(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mailboxes' AND COLUMN_NAME = 'used_bytes'",
  );
  if (usedBytes.length === 0) await pool.query("ALTER TABLE mailboxes ADD COLUMN used_bytes BIGINT NULL");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      mailbox VARCHAR(160) NOT NULL,
      folder ENUM('inbox','sent','drafts','trash','spam') NOT NULL,
      from_email VARCHAR(160) NOT NULL,
      to_email VARCHAR(160) NOT NULL,
      subject VARCHAR(200) NOT NULL,
      body MEDIUMTEXT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      KEY messages_box (mailbox, folder, created_at)
    )
  `);
  // Webmail flags. Messages that existed before this column count as already read.
  if (await addColumnIfMissing("messages", "is_read", "TINYINT(1) NOT NULL DEFAULT 0")) {
    await pool.query("UPDATE messages SET is_read = 1");
  }
  await addColumnIfMissing("messages", "is_starred", "TINYINT(1) NOT NULL DEFAULT 0");
  await addColumnIfMissing("messages", "is_important", "TINYINT(1) NOT NULL DEFAULT 0");
  await addColumnIfMissing("messages", "labels", "JSON NULL");
  await addColumnIfMissing("messages", "updated_at", "DATETIME(3) NULL");
  // Custom folder of a message kept in the database (null = it sits in its standard folder).
  await addColumnIfMissing("messages", "folder_id", "VARCHAR(32) NULL");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mail_labels (
      mailbox VARCHAR(160) NOT NULL,
      message_id VARCHAR(64) NOT NULL,
      label VARCHAR(40) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (mailbox, message_id, label),
      KEY mail_labels_box (mailbox, label)
    )
  `);
}

/** Labels of real mail-server messages, for one mailbox. */
export function labelsFor(mailbox: string) {
  return async (ids: string[]) => {
    const result = new Map<string, string[]>();
    if (!ids.length) return result;
    const [rows] = await getPool().query<RowDataPacket[]>(
      "SELECT message_id, label FROM mail_labels WHERE mailbox = ? AND message_id IN (?) ORDER BY label ASC",
      [mailbox, ids],
    );
    for (const row of rows) {
      const id = String(row.message_id);
      result.set(id, [...(result.get(id) ?? []), String(row.label)]);
    }
    return result;
  };
}

/** Response for a mail-server problem. Nothing was changed. */
export function mailServerError(error: unknown) {
  if (error instanceof MailboxNotLinkedError) return { status: 409, body: { success: false, message: error.message } };
  console.error("[stalwart mail]", error);
  const detail = error instanceof StalwartError ? error.message : "The mail server could not complete the request";
  return { status: 502, body: { success: false, message: `${detail}. Try again in a moment.` } };
}

const MAX_RECIPIENTS = 50;

/** One address, a comma/semicolon separated string, or a list of addresses. Returns null if any is invalid. */
function recipientList(value: unknown): string[] | null {
  if (value === undefined || value === null || value === "") return [];
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;]/) : null;
  if (!raw) return null;
  const list: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const email = item.trim().toLowerCase();
    if (!email) continue;
    if (!validEmail(email) || email.length > 160) return null;
    if (!list.includes(email)) list.push(email);
  }
  return list;
}

type ParsedOutgoing = { ok: true; message: Outgoing; draftId?: string } | { ok: false; status: number; message: string };

/** Reads to / cc / bcc / subject / body / attachments / draftId from a send or draft request. */
function parseOutgoing(body: Record<string, unknown>, mode: "send" | "draft"): ParsedOutgoing {
  const to = recipientList(body.to);
  const cc = recipientList(body.cc);
  const bcc = recipientList(body.bcc);
  if (!to || !cc || !bcc) return { ok: false, status: 400, message: "to, cc, and bcc must be valid email addresses" };
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) return { ok: false, status: 400, message: `At most ${MAX_RECIPIENTS} recipients in total` };
  const subject = clean(body.subject, 200);
  const text = typeof body.body === "string" ? body.body.slice(0, 100000) : "";
  if (mode === "send" && (!to.length || !subject || !text.trim())) {
    return { ok: false, status: 400, message: "to, subject, and body are required" };
  }
  const attachments: { attachmentId: string; name: string; type: string }[] = [];
  if (body.attachments !== undefined) {
    if (!Array.isArray(body.attachments) || body.attachments.length > 10) return { ok: false, status: 400, message: "attachments must be a list of up to 10 files" };
    for (const item of body.attachments as Record<string, unknown>[]) {
      const attachmentId = clean(item?.attachmentId, 200);
      const name = clean(item?.name, 200) || "attachment";
      const type = clean(item?.type, 100) || "application/octet-stream";
      if (!attachmentId) return { ok: false, status: 400, message: "Each attachment needs the attachmentId from /api/mail/attachments" };
      attachments.push({ attachmentId, name, type });
    }
  }
  const draftId = clean(body.draftId, 80) || undefined;
  return { ok: true, message: { to, cc, bcc, subject, text: text.trim() ? text : "", attachments }, draftId };
}

function pageNumber(value: unknown, fallback: number, max: number) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 ? Math.min(number, max) : fallback;
}

export function messageLabels(value: string | string[] | null | undefined) {
  if (!value) return [] as string[];
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string");
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function prepareMail() {
  if (!ready) {
    ready = ensureMail().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

async function employeeMailbox(request: Request) {
  if ((process.env.AUTH_JWT_SECRET ?? "").length < 24) {
    return { error: Response.json({ success: false, message: "Mail is not configured." }, { status: 503 }) };
  }
  const token = readAuthToken(request.headers.get("authorization"));
  if (!token) return { error: Response.json({ success: false, message: "A valid login token is required" }, { status: 401 }) };
  if (token.role !== "employee") {
    return { error: Response.json({ success: false, message: "Only an employee can use this mailbox" }, { status: 403 }) };
  }
  await prepareMail();
  if (!(await sessionActive(token, request))) {
    return { error: Response.json({ success: false, message: "This session has ended. Log in again." }, { status: 401 }) };
  }
  const pool = getPool();
  const [users] = await pool.query<UserRow[]>("SELECT email, company_id FROM users WHERE email = ? AND role = 'employee' LIMIT 1", [token.email]);
  const user = users[0];
  if (!user || !user.company_id) return { error: Response.json({ success: false, message: "Employee account was not found" }, { status: 403 }) };
  const [companies] = await pool.query<CompanyRow[]>("SELECT id, status, storage_gb, mailbox_limit FROM companies WHERE id = ? LIMIT 1", [user.company_id]);
  const company = companies[0];
  const [mailboxes] = await pool.query<MailboxRow[]>(
    "SELECT id, company_id, email, status, used_gb, used_bytes, storage_gb FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1",
    [user.company_id, user.email],
  );
  const mailbox = mailboxes[0];
  if (!company || !mailbox) return { error: Response.json({ success: false, message: "Mailbox was not found" }, { status: 404 }) };
  return { company, mailbox };
}

async function readBody(request: Request) {
  const raw = await request.text();
  if (raw.length > 1_000_000) return { error: Response.json({ success: false, message: "Request body is too large" }, { status: 413 }) };
  if (!raw.length) return { body: {} as Record<string, unknown> };
  try {
    return { body: JSON.parse(raw) as Record<string, unknown> };
  } catch {
    return { error: Response.json({ success: false, message: "Request body must be JSON" }, { status: 400 }) };
  }
}

function withinRate(email: string) {
  const now = Date.now();
  const recent = (sends.get(email) || []).filter((time) => now - time < 60_000);
  if (recent.length >= 30) return false;
  recent.push(now);
  sends.set(email, recent);
  return true;
}

function capBytes(gb: number) {
  return Math.round(gb * 1024 ** 3);
}

export async function listMail(request: Request) {
  const owner = await employeeMailbox(request);
  if ("error" in owner && owner.error) return { status: owner.error.status, body: await owner.error.json() };
  const parsed = await readBody(request);
  if ("error" in parsed && parsed.error) return { status: parsed.error.status, body: await parsed.error.json() };
  const requested = clean(parsed.body.folder, 64) || "inbox";
  const folder = FOLDERS.includes(requested.toLowerCase() as Folder) ? requested.toLowerCase() : requested;
  const custom = !FOLDERS.includes(folder as Folder);
  if (custom && !(stalwartConfigured() ? isCustomFolder(folder) : /^fld_[a-f0-9]{16}$/.test(folder))) {
    return { status: 400, body: { success: false, message: "folder must be inbox, sent, drafts, trash, spam, or a custom folder id" } };
  }
  if (stalwartConfigured()) {
    // Real mail from the mail server, newest first. Optional paging: { "limit": 1-200 (default 100), "page": 1, 2, ... }
    const limit = pageNumber(parsed.body.limit, 100, 200);
    const page = pageNumber(parsed.body.page, 1, 100000);
    try {
      const result = await listMessages(owner.mailbox.email, folder as FolderRef, { limit, position: (page - 1) * limit }, labelsFor(owner.mailbox.email));
      if (!result) return { status: 404, body: { success: false, message: "Folder was not found" } };
      return {
        status: 200,
        body: { success: true, folder, count: result.messages.length, total: result.total, page, limit, messages: result.messages },
      };
    } catch (error) {
      return mailServerError(error);
    }
  }
  if (custom) {
    const [owned] = await getPool().query<RowDataPacket[]>("SELECT id FROM webmail_folders WHERE id = ? AND mailbox = ? LIMIT 1", [folder, owner.mailbox.email]);
    if (!owned.length) return { status: 404, body: { success: false, message: "Folder was not found" } };
  }
  const [rows] = custom
    ? await getPool().query<MessageRow[]>(
        "SELECT id, mailbox, folder, from_email, to_email, subject, created_at, is_read, is_starred, is_important, labels FROM messages WHERE mailbox = ? AND folder_id = ? ORDER BY created_at DESC",
        [owner.mailbox.email, folder],
      )
    : await getPool().query<MessageRow[]>(
        "SELECT id, mailbox, folder, from_email, to_email, subject, created_at, is_read, is_starred, is_important, labels FROM messages WHERE mailbox = ? AND folder = ? AND folder_id IS NULL ORDER BY created_at DESC",
        [owner.mailbox.email, folder],
      );
  const messages = rows.map((row) => (custom ? { ...present(row, false), folder } : present(row, false)));
  return { status: 200, body: { success: true, folder, count: messages.length, total: messages.length, messages } };
}

export async function readMail(request: Request) {
  const owner = await employeeMailbox(request);
  if ("error" in owner && owner.error) return { status: owner.error.status, body: await owner.error.json() };
  const parsed = await readBody(request);
  if ("error" in parsed && parsed.error) return { status: parsed.error.status, body: await parsed.error.json() };
  const messageId = clean(parsed.body.messageId, 80);
  if (stalwartConfigured()) {
    if (!messageId) return { status: 404, body: { success: false, message: "Message was not found in this mailbox" } };
    try {
      const message = await readMessage(owner.mailbox.email, messageId, labelsFor(owner.mailbox.email));
      if (!message) return { status: 404, body: { success: false, message: "Message was not found in this mailbox" } };
      return { status: 200, body: { success: true, message } };
    } catch (error) {
      return mailServerError(error);
    }
  }
  const [rows] = await getPool().query<MessageRow[]>(
    "SELECT id, mailbox, folder, from_email, to_email, subject, body, created_at, is_read, is_starred, is_important, labels FROM messages WHERE id = ? AND mailbox = ? LIMIT 1",
    [messageId, owner.mailbox.email],
  );
  const message = rows[0];
  if (!message) return { status: 404, body: { success: false, message: "Message was not found in this mailbox" } };
  return { status: 200, body: { success: true, message: present(message, true) } };
}

async function companyUsedBytes(companyId: string) {
  const [rows] = await getPool().query<MailboxRow[]>("SELECT used_gb, used_bytes FROM mailboxes WHERE company_id = ?", [companyId]);
  return rows.reduce((sum, mailbox) => sum + bytesOf(mailbox), 0);
}

export async function sendMail(request: Request) {
  const owner = await employeeMailbox(request);
  if ("error" in owner && owner.error) return { status: owner.error.status, body: await owner.error.json() };
  const parsed = await readBody(request);
  if ("error" in parsed && parsed.error) return { status: parsed.error.status, body: await parsed.error.json() };
  const outgoing = parseOutgoing(parsed.body, "send");
  if (!outgoing.ok) return { status: outgoing.status, body: { success: false, message: outgoing.message } };
  const recipients = outgoing.message;
  const to = recipients.to.join(", ");
  const subject = recipients.subject;
  const text = recipients.text;
  if (owner.company.status !== "active" || owner.mailbox.status !== "active") {
    return { status: 409, body: { success: false, message: "This mailbox cannot send while it is suspended" } };
  }
  if (!withinRate(owner.mailbox.email)) {
    return { status: 429, body: { success: false, message: "Sending limit reached. Try again in a minute." } };
  }
  if (stalwartConfigured()) {
    // Sent as the employee through the mail server (colleagues and outside addresses alike); kept in their Sent folder.
    try {
      const result = await sendMessage(owner.mailbox.email, recipients, outgoing.draftId);
      if (!result) return { status: 404, body: { success: false, message: "Draft was not found in this mailbox" } };
      return {
        status: 201,
        body: {
          success: true,
          message: "Message sent",
          sent: {
            messageId: result.messageId,
            folder: "sent",
            from: owner.mailbox.email,
            to,
            cc: recipients.cc,
            bcc: recipients.bcc,
            subject,
            createdAt: result.createdAt,
            attachments: recipients.attachments?.length ?? 0,
          },
          delivered: true,
          inboxMessageId: null,
          acceptedByMailServer: true,
        },
      };
    } catch (error) {
      return mailServerError(error);
    }
  }
  if (recipients.attachments?.length) {
    return { status: 503, body: { success: false, message: "Attachments need the mail server, which is not connected here" } };
  }
  if (recipients.to.length > 1 || recipients.cc.length || recipients.bcc.length) {
    return sendToSeveralInDatabase(owner, recipients, outgoing.draftId);
  }
  if (outgoing.draftId) {
    await getPool().query("DELETE FROM messages WHERE id = ? AND mailbox = ? AND folder = 'drafts'", [outgoing.draftId, owner.mailbox.email]);
  }
  const bytes = Buffer.byteLength(`${subject}\n${text}`);
  const mailboxCap = capBytes(Number(owner.mailbox.storage_gb || owner.company.storage_gb || 0));
  const companyCap = capBytes(Number(owner.company.storage_gb || 0) * Number(owner.company.mailbox_limit || 0));
  const mailboxUsed = bytesOf(owner.mailbox);
  const companyUsed = await companyUsedBytes(owner.company.id);
  if (!mailboxCap || !companyCap || mailboxUsed + bytes > mailboxCap || companyUsed + bytes > companyCap) {
    return { status: 409, body: { success: false, message: "Mailbox storage limit reached" } };
  }

  const pool = getPool();
  const [localRows] = await pool.query<MailboxRow[]>(
    "SELECT id, company_id, email, status, used_gb, used_bytes, storage_gb FROM mailboxes WHERE email = ? LIMIT 1",
    [to],
  );
  const local = localRows[0];
  const [localCompanyRows] = local
    ? await pool.query<CompanyRow[]>("SELECT id, status, storage_gb, mailbox_limit FROM companies WHERE id = ? LIMIT 1", [local.company_id])
    : [[] as CompanyRow[]];
  const localCompany = localCompanyRows[0];
  let smtpConfig: StalwartSmtpConfig | null = null;
  if (!local) {
    try {
      smtpConfig = getStalwartSmtpConfig();
    } catch (error) {
      console.error("Invalid Stalwart SMTP configuration:", error);
      return {
        status: 503,
        body: { success: false, message: "Stalwart SMTP is only partially or incorrectly configured." },
      };
    }
  }
  const now = new Date();
  const sentId = `msg_${randomBytes(8).toString("hex")}`;
  let inboxId: string | null = null;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      "INSERT INTO messages (id, mailbox, folder, from_email, to_email, subject, body, is_read, created_at) VALUES (?, ?, 'sent', ?, ?, ?, ?, 1, ?)",
      [sentId, owner.mailbox.email, owner.mailbox.email, to, subject, text, now],
    );
    const senderBytes = mailboxUsed + bytes;
    await connection.query("UPDATE mailboxes SET used_bytes = ?, used_gb = ? WHERE id = ?", [
      senderBytes,
      Math.round((senderBytes / 1024 ** 3) * 10) / 10,
      owner.mailbox.id,
    ]);
    const sameMailbox = local && local.email === owner.mailbox.email;
    const otherMailbox = local && localCompany && local.email !== owner.mailbox.email;
    if (sameMailbox) {
      inboxId = `msg_${randomBytes(8).toString("hex")}`;
      await connection.query(
        "INSERT INTO messages (id, mailbox, folder, from_email, to_email, subject, body, created_at) VALUES (?, ?, 'inbox', ?, ?, ?, ?, ?)",
        [inboxId, owner.mailbox.email, owner.mailbox.email, to, subject, text, now],
      );
    } else if (otherMailbox && localCompany.status === "active" && local.status === "active") {
      const localCap = capBytes(Number(local.storage_gb || localCompany.storage_gb || 0));
      const localCompanyCap = capBytes(Number(localCompany.storage_gb || 0) * Number(localCompany.mailbox_limit || 0));
      const localUsed = bytesOf(local);
      const localCompanyUsed = local.company_id === owner.company.id ? companyUsed + bytes : await companyUsedBytes(local.company_id);
      if (localCap && localCompanyCap && localUsed + bytes <= localCap && localCompanyUsed + bytes <= localCompanyCap) {
        inboxId = `msg_${randomBytes(8).toString("hex")}`;
        await connection.query(
          "INSERT INTO messages (id, mailbox, folder, from_email, to_email, subject, body, created_at) VALUES (?, ?, 'inbox', ?, ?, ?, ?, ?)",
          [inboxId, local.email, owner.mailbox.email, to, subject, text, now],
        );
        const next = localUsed + bytes;
        await connection.query("UPDATE mailboxes SET used_bytes = ?, used_gb = ? WHERE id = ?", [
          next,
          Math.round((next / 1024 ** 3) * 10) / 10,
          local.id,
        ]);
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const sent = {
    messageId: sentId,
    folder: "sent",
    from: owner.mailbox.email,
    to,
    subject,
    createdAt: now.toISOString(),
  };
  if (smtpConfig) {
    try {
      await sendStalwartSmtpEmail(smtpConfig, {
        from: owner.mailbox.email,
        to,
        subject,
        text,
      });
    } catch (error) {
      console.error("Stalwart SMTP submission failed:", error);
      return {
        status: 502,
        body: {
          success: false,
          message: "Message was saved in Sent, but Stalwart did not accept it. Check mail-server logs before retrying.",
          sent,
          delivered: false,
          inboxMessageId: null,
        },
      };
    }
  }

  return {
    status: 201,
    body: {
      success: true,
      message: smtpConfig
        ? "Message accepted by Stalwart for delivery."
        : inboxId
          ? "Message sent"
          : local
            ? "Message saved in Sent. The recipient mailbox could not store it."
            : "Message saved in Sent. External delivery waits for the mail server.",
      sent,
      delivered: Boolean(local && inboxId),
      inboxMessageId: inboxId,
      ...(smtpConfig ? { acceptedByMailServer: true } : {}),
    },
  };
}

type MailOwner = { company: CompanyRow; mailbox: MailboxRow };

/**
 * Database mode (no mail server): one Sent copy, and an Inbox copy for every SurfSync mailbox among
 * to / cc / bcc that is active and has room. Outside addresses wait for the mail server.
 */
async function sendToSeveralInDatabase(owner: MailOwner, message: Outgoing, draftId?: string) {
  const pool = getPool();
  const everyone = [...new Set([...message.to, ...message.cc, ...message.bcc])];
  const shownTo = message.to.join(", ");
  const storedTo = shownTo.length > 160 ? `${shownTo.slice(0, 157)}...` : shownTo;
  const bytes = Buffer.byteLength(`${message.subject}\n${message.text}`);
  const senderCap = capBytes(Number(owner.mailbox.storage_gb || owner.company.storage_gb || 0));
  if (!senderCap || bytesOf(owner.mailbox) + bytes > senderCap) return { status: 409, body: { success: false, message: "Mailbox storage limit reached" } };
  const now = new Date();
  const sentId = `msg_${randomBytes(8).toString("hex")}`;
  const delivered: string[] = [];
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    if (draftId) await connection.query("DELETE FROM messages WHERE id = ? AND mailbox = ? AND folder = 'drafts'", [draftId, owner.mailbox.email]);
    await connection.query(
      "INSERT INTO messages (id, mailbox, folder, from_email, to_email, subject, body, is_read, created_at) VALUES (?, ?, 'sent', ?, ?, ?, ?, 1, ?)",
      [sentId, owner.mailbox.email, owner.mailbox.email, storedTo, message.subject, message.text, now],
    );
    const senderNext = bytesOf(owner.mailbox) + bytes;
    await connection.query("UPDATE mailboxes SET used_bytes = ?, used_gb = ? WHERE id = ?", [senderNext, Math.round((senderNext / 1024 ** 3) * 10) / 10, owner.mailbox.id]);
    for (const address of everyone) {
      const [rows] = await connection.query<MailboxRow[]>(
        "SELECT id, company_id, email, status, used_gb, used_bytes, storage_gb FROM mailboxes WHERE email = ? LIMIT 1",
        [address],
      );
      const local = rows[0];
      if (!local || local.status !== "active") continue;
      const [companies] = await connection.query<CompanyRow[]>("SELECT id, status, storage_gb, mailbox_limit FROM companies WHERE id = ? LIMIT 1", [local.company_id]);
      const company = companies[0];
      if (!company || company.status !== "active") continue;
      const cap = capBytes(Number(local.storage_gb || company.storage_gb || 0));
      const used = local.email === owner.mailbox.email ? senderNext : bytesOf(local);
      if (!cap || used + bytes > cap) continue;
      await connection.query(
        "INSERT INTO messages (id, mailbox, folder, from_email, to_email, subject, body, created_at) VALUES (?, ?, 'inbox', ?, ?, ?, ?, ?)",
        [`msg_${randomBytes(8).toString("hex")}`, local.email, owner.mailbox.email, storedTo, message.subject, message.text, now],
      );
      const next = used + bytes;
      await connection.query("UPDATE mailboxes SET used_bytes = ?, used_gb = ? WHERE id = ?", [next, Math.round((next / 1024 ** 3) * 10) / 10, local.id]);
      delivered.push(address);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const waiting = everyone.filter((address) => !delivered.includes(address));
  return {
    status: 201,
    body: {
      success: true,
      message: waiting.length ? "Message sent to SurfSync mailboxes. Other addresses wait for the mail server." : "Message sent",
      sent: { messageId: sentId, folder: "sent", from: owner.mailbox.email, to: shownTo, cc: message.cc, bcc: message.bcc, subject: message.subject, createdAt: now.toISOString() },
      delivered: waiting.length === 0,
      deliveredTo: delivered,
      notDelivered: waiting,
      inboxMessageId: null,
    },
  };
}

/** POST /api/mail/draft  body: { "draftId"?, "to"?, "cc"?, "bcc"?, "subject"?, "body"?, "attachments"? } — saves or replaces a draft. */
export async function saveMailDraft(request: Request) {
  const owner = await employeeMailbox(request);
  if ("error" in owner && owner.error) return { status: owner.error.status, body: await owner.error.json() };
  const parsed = await readBody(request);
  if ("error" in parsed && parsed.error) return { status: parsed.error.status, body: await parsed.error.json() };
  if (owner.company.status !== "active" || owner.mailbox.status !== "active") {
    return { status: 409, body: { success: false, message: "This mailbox is suspended" } };
  }
  const outgoing = parseOutgoing(parsed.body, "draft");
  if (!outgoing.ok) return { status: outgoing.status, body: { success: false, message: outgoing.message } };
  const draft = outgoing.message;
  if (stalwartConfigured()) {
    try {
      const saved = await saveDraft(owner.mailbox.email, draft, outgoing.draftId);
      if (!saved) return { status: 404, body: { success: false, message: "Draft was not found in this mailbox" } };
      return { status: outgoing.draftId ? 200 : 201, body: { success: true, message: "Draft saved", draft: { draftId: saved.draftId, messageId: saved.draftId, savedAt: saved.savedAt } } };
    } catch (error) {
      return mailServerError(error);
    }
  }
  if (draft.attachments?.length) return { status: 503, body: { success: false, message: "Attachments need the mail server, which is not connected here" } };
  const pool = getPool();
  const shownTo = draft.to.join(", ");
  const storedTo = shownTo.length > 160 ? `${shownTo.slice(0, 157)}...` : shownTo;
  const now = new Date();
  if (outgoing.draftId) {
    const [result] = await pool.query<ResultSetHeader>(
      "UPDATE messages SET to_email = ?, subject = ?, body = ?, updated_at = ? WHERE id = ? AND mailbox = ? AND folder = 'drafts'",
      [storedTo, draft.subject, draft.text, now, outgoing.draftId, owner.mailbox.email],
    );
    if (!result.affectedRows) return { status: 404, body: { success: false, message: "Draft was not found in this mailbox" } };
    return { status: 200, body: { success: true, message: "Draft saved", draft: { draftId: outgoing.draftId, messageId: outgoing.draftId, savedAt: now.toISOString() } } };
  }
  const id = `msg_${randomBytes(8).toString("hex")}`;
  await pool.query(
    "INSERT INTO messages (id, mailbox, folder, from_email, to_email, subject, body, is_read, created_at) VALUES (?, ?, 'drafts', ?, ?, ?, ?, 1, ?)",
    [id, owner.mailbox.email, owner.mailbox.email, storedTo, draft.subject, draft.text, now],
  );
  return { status: 201, body: { success: true, message: "Draft saved", draft: { draftId: id, messageId: id, savedAt: now.toISOString() } } };
}

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** POST /api/mail/attachments  multipart form with a "file" field (up to 25 MB). Needs the mail server. */
export async function uploadMailAttachment(request: Request) {
  const owner = await employeeMailbox(request);
  if ("error" in owner && owner.error) return { status: owner.error.status, body: await owner.error.json() };
  if (!stalwartConfigured()) return { status: 503, body: { success: false, message: "Attachments need the mail server, which is not connected here" } };
  if (owner.company.status !== "active" || owner.mailbox.status !== "active") {
    return { status: 409, body: { success: false, message: "This mailbox is suspended" } };
  }
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_ATTACHMENT_BYTES + 1024 * 1024) return { status: 413, body: { success: false, message: "The file is larger than 25 MB" } };
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { status: 400, body: { success: false, message: "Send the file as multipart/form-data in a field named file" } };
  }
  const file = form.get("file");
  if (!file || typeof file === "string") return { status: 400, body: { success: false, message: "Send the file in a field named file" } };
  if (file.size === 0) return { status: 400, body: { success: false, message: "The file is empty" } };
  if (file.size > MAX_ATTACHMENT_BYTES) return { status: 413, body: { success: false, message: "The file is larger than 25 MB" } };
  const name = (file.name || "attachment").replace(/[\\/\r\n]/g, "_").slice(0, 200);
  const type = file.type || "application/octet-stream";
  try {
    const uploaded = await uploadAttachment(owner.mailbox.email, new Uint8Array(await file.arrayBuffer()), type);
    return { status: 201, body: { success: true, message: "File uploaded", attachment: { attachmentId: uploaded.attachmentId, name, type, size: uploaded.size || file.size } } };
  } catch (error) {
    return mailServerError(error);
  }
}

/**
 * GET /api/mail/attachments/download?messageId=...&attachmentId=...  (employee, mail server only)
 * Streams one attachment of a message in the employee's own mailbox. Always sent as a download, never shown inline.
 */
export async function downloadMailAttachment(request: Request): Promise<Response> {
  const owner = await employeeMailbox(request);
  if ("error" in owner && owner.error) return owner.error;
  if (!stalwartConfigured()) return Response.json({ success: false, message: "Attachments need the mail server, which is not connected here" }, { status: 503 });
  const params = new URL(request.url).searchParams;
  const messageId = params.get("messageId") ?? "";
  const attachmentId = params.get("attachmentId") ?? "";
  const safe = /^[A-Za-z0-9_-]{1,200}$/;
  if (!safe.test(messageId) || !safe.test(attachmentId)) {
    return Response.json({ success: false, message: "messageId and attachmentId are required" }, { status: 400 });
  }
  try {
    const file = await downloadAttachment(owner.mailbox.email, messageId, attachmentId);
    if (!file) return Response.json({ success: false, message: "Attachment was not found in this mailbox" }, { status: 404 });
    const ascii = file.name.replace(/[^ -~]/g, "_");
    const headers = new Headers({
      "content-type": file.type,
      "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "access-control-expose-headers": "Content-Disposition",
    });
    if (file.size > 0) headers.set("content-length", String(file.size));
    return new Response(file.body, { status: 200, headers });
  } catch (error) {
    const result = mailServerError(error);
    return Response.json(result.body, { status: result.status });
  }
}
