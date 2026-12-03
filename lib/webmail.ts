import type { RowDataPacket } from "mysql2";
import { audit } from "@/lib/audit";
import { getPool } from "@/lib/db";
import { fail, iso, newId, paging, parseJsonColumn, readJson, text, validEmail, validPhone, type JsonBody } from "@/lib/http";
import { mailServerError, messageLabels, prepareMail } from "@/lib/mail";
import { stalwartConfigured } from "@/lib/stalwart";
import { syncMailRules, type Vacation } from "@/lib/mail-rules";
import { StalwartError } from "@/lib/stalwart";
import { findMessages, isCustomFolder, mailboxUsage, mailFolderCounts, updateMessages, type FolderRef, type MailAction as ServerMailAction } from "@/lib/stalwart-mail";
import { preparePanelTables } from "@/lib/schema-v2";
import { attendeesOf, notifyAttendees, parseAttendees, type InviteEvent } from "@/lib/calendar-invites";
import { companyForUser, requireSession } from "@/lib/session";

type Row = RowDataPacket & Record<string, unknown>;

const FOLDERS = ["inbox", "sent", "drafts", "trash", "spam"] as const;
type Folder = (typeof FOLDERS)[number];
const FOLDER_NAMES: Record<Folder, string> = { inbox: "Inbox", sent: "Sent", drafts: "Drafts", trash: "Trash", spam: "Spam" };

/** The signed-in employee, their active company, and their mailbox. */
export async function employeeContext(request: Request) {
  const session = await requireSession(request, ["employee"]);
  if ("error" in session) return session;
  const company = await companyForUser(session.user);
  if (!company) return { error: fail(404, "Company was not found") };
  if (company.status !== "active") return { error: fail(409, "This company is suspended") };
  await prepareMail();
  await preparePanelTables();
  const [rows] = await getPool().query<Row[]>(
    "SELECT id, email, status, used_gb, used_bytes FROM mailboxes WHERE company_id = ? AND email = ? LIMIT 1",
    [company.id, session.user.email],
  );
  const mailbox = rows[0];
  if (!mailbox) return { error: fail(404, "Mailbox was not found") };
  if (mailbox.status !== "active") return { error: fail(409, "This mailbox is suspended") };
  return { ...session, company, mailbox: { id: String(mailbox.id), email: String(mailbox.email), usedBytes: mailbox.used_bytes, usedGb: mailbox.used_gb } };
}

/* ------------------------------------------------------- GET /webmail/folders */

export async function folders(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const pool = getPool();
  if (stalwartConfigured()) {
    try {
      const counts = await mailFolderCounts(context.mailbox.email);
      const [labelRows] = await pool.query<Row[]>(
        "SELECT label, COUNT(*) AS total FROM mail_labels WHERE mailbox = ? GROUP BY label ORDER BY label ASC",
        [context.mailbox.email],
      );
      // Keep the storage shown on the dashboards in step with the real mailbox (best effort).
      await mailboxUsage(context.mailbox.email)
        .then((usage) =>
          pool.query("UPDATE mailboxes SET used_bytes = ?, used_gb = ? WHERE id = ?", [
            usage.usedBytes,
            Math.round((usage.usedBytes / 1024 ** 3) * 10) / 10,
            context.mailbox.id,
          ]),
        )
        .catch(() => undefined);
      return Response.json({
        success: true,
        mailbox: context.mailbox.email,
        folders: FOLDERS.map((id) => ({
          id,
          name: FOLDER_NAMES[id],
          total: counts.folders[id].total,
          unread: id === "sent" || id === "drafts" ? 0 : counts.folders[id].unread,
        })),
        views: [
          { id: "starred", name: "Starred", total: counts.starred },
          { id: "important", name: "Important", total: counts.important },
        ],
        labels: labelRows.map((row) => ({ name: String(row.label), total: Number(row.total) })),
        custom: counts.custom,
      });
    } catch (error) {
      const failure = mailServerError(error);
      return Response.json(failure.body, { status: failure.status });
    }
  }
  const [counts] = await pool.query<Row[]>(
    `SELECT folder, COUNT(*) AS total, SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread
     FROM messages WHERE mailbox = ? AND folder_id IS NULL GROUP BY folder`,
    [context.mailbox.email],
  );
  const [special] = await pool.query<Row[]>(
    `SELECT SUM(CASE WHEN is_starred = 1 AND folder <> 'trash' THEN 1 ELSE 0 END) AS starred,
            SUM(CASE WHEN is_important = 1 AND folder <> 'trash' THEN 1 ELSE 0 END) AS important
     FROM messages WHERE mailbox = ?`,
    [context.mailbox.email],
  );
  const [labelled] = await pool.query<Row[]>("SELECT labels FROM messages WHERE mailbox = ? AND labels IS NOT NULL", [context.mailbox.email]);
  const byFolder = new Map(counts.map((row) => [String(row.folder), row]));
  const labelCounts = new Map<string, number>();
  for (const row of labelled) {
    for (const label of messageLabels(row.labels as string | string[] | null)) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return Response.json({
    success: true,
    mailbox: context.mailbox.email,
    folders: FOLDERS.map((id) => ({
      id,
      name: FOLDER_NAMES[id],
      total: Number(byFolder.get(id)?.total ?? 0),
      unread: id === "sent" || id === "drafts" ? 0 : Number(byFolder.get(id)?.unread ?? 0),
    })),
    views: [
      { id: "starred", name: "Starred", total: Number(special[0]?.starred ?? 0) },
      { id: "important", name: "Important", total: Number(special[0]?.important ?? 0) },
    ],
    labels: [...labelCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, total]) => ({ name, total })),
    custom: await databaseCustomFolders(context.mailbox.email),
  });
}

/** Custom folders of mail kept in the database, with their counts. */
export async function databaseCustomFolders(mailbox: string) {
  const [rows] = await getPool().query<Row[]>(
    `SELECT f.id, f.name, COUNT(m.id) AS total, SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END) AS unread
     FROM webmail_folders f LEFT JOIN messages m ON m.folder_id = f.id AND m.mailbox = f.mailbox
     WHERE f.mailbox = ? GROUP BY f.id, f.name ORDER BY f.name ASC`,
    [mailbox],
  );
  return rows.map((row) => ({ id: String(row.id), name: String(row.name), total: Number(row.total ?? 0), unread: Number(row.unread ?? 0) }));
}

/* --------------------------------------------------------- POST /mail/update */

const ACTIONS = ["read", "unread", "star", "unstar", "important", "unimportant", "move", "delete", "restore", "label", "unlabel"] as const;
type MailAction = (typeof ACTIONS)[number];

function cleanLabel(value: unknown) {
  const label = text(value, 40).replace(/\s+/g, " ");
  return /^[\p{L}\p{N} _.-]{1,40}$/u.test(label) ? label : "";
}

/**
 * body: { "messageIds": ["msg_..."] (or "messageId"), "action": "read|unread|star|unstar|important|unimportant|move|delete|restore|label|unlabel",
 *         "folder"?: "inbox|spam|trash|sent|drafts" (move), "label"?: "Clients" (label/unlabel) }
 * delete moves to Trash; deleting a message that is already in Trash removes it permanently and frees its storage.
 */
export async function updateMail(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 50_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const action = text(body.action, 20).toLowerCase() as MailAction;
  if (!ACTIONS.includes(action)) return fail(400, `action must be one of: ${ACTIONS.join(", ")}`);
  const rawIds = Array.isArray(body.messageIds) ? body.messageIds : body.messageId !== undefined ? [body.messageId] : [];
  const ids = [...new Set(rawIds.map((id) => text(id, 40)).filter(Boolean))];
  if (!ids.length) return fail(400, "messageIds is required");
  if (ids.length > 200) return fail(400, "Update at most 200 messages at a time");

  const pool = getPool();
  const owner = context.mailbox.email;
  if (stalwartConfigured()) return updateServerMail(owner, ids, action, body, context.user.id);
  const [found] = await pool.query<Row[]>(
    "SELECT id, folder, from_email, subject, body, labels FROM messages WHERE mailbox = ? AND id IN (?)",
    [owner, ids],
  );
  if (!found.length) return fail(404, "No matching messages were found in this mailbox");
  const foundIds = found.map((row) => String(row.id));
  const now = new Date();

  const flags: Partial<Record<MailAction, [string, number]>> = {
    read: ["is_read", 1],
    unread: ["is_read", 0],
    star: ["is_starred", 1],
    unstar: ["is_starred", 0],
    important: ["is_important", 1],
    unimportant: ["is_important", 0],
  };
  const flag = flags[action];
  let deleted = 0;
  if (flag) {
    await pool.query(`UPDATE messages SET ${flag[0]} = ?, updated_at = ? WHERE mailbox = ? AND id IN (?)`, [flag[1], now, owner, foundIds]);
  } else if (action === "move" && /^fld_[a-f0-9]{16}$/.test(text(body.folder, 64))) {
    const folderId = text(body.folder, 64);
    const [owned] = await pool.query<Row[]>("SELECT id FROM webmail_folders WHERE id = ? AND mailbox = ? LIMIT 1", [folderId, owner]);
    if (!owned.length) return fail(404, "Folder was not found");
    const movable = found.filter((row) => row.folder !== "trash").map((row) => String(row.id));
    if (movable.length) {
      await pool.query("UPDATE messages SET folder = 'inbox', folder_id = ?, updated_at = ? WHERE mailbox = ? AND id IN (?)", [folderId, now, owner, movable]);
    }
  } else if (action === "move") {
    const folder = text(body.folder, 20).toLowerCase() as Folder;
    if (!FOLDERS.includes(folder)) return fail(400, "folder must be inbox, sent, drafts, trash, spam, or a custom folder id");
    // Sent and Drafts only take back the user's own messages, so received mail cannot be filed as sent.
    const allowed = found.filter((row) => (folder === "sent" || folder === "drafts" ? row.from_email === owner : true)).map((row) => String(row.id));
    if (!allowed.length) return fail(400, `Only your own messages can be moved to ${FOLDER_NAMES[folder]}`);
    await pool.query("UPDATE messages SET folder = ?, folder_id = NULL, updated_at = ? WHERE mailbox = ? AND id IN (?)", [folder, now, owner, allowed]);
  } else if (action === "restore") {
    const inTrash = found.filter((row) => row.folder === "trash");
    for (const row of inTrash) {
      const folder = row.from_email === owner ? "sent" : "inbox";
      await pool.query("UPDATE messages SET folder = ?, folder_id = NULL, updated_at = ? WHERE id = ? AND mailbox = ?", [folder, now, row.id, owner]);
    }
  } else if (action === "delete") {
    const toTrash = found.filter((row) => row.folder !== "trash").map((row) => String(row.id));
    const permanent = found.filter((row) => row.folder === "trash");
    if (toTrash.length) {
      await pool.query("UPDATE messages SET folder = 'trash', folder_id = NULL, updated_at = ? WHERE mailbox = ? AND id IN (?)", [now, owner, toTrash]);
    }
    if (permanent.length) {
      // Same size rule as sending: subject + newline + body, counted against the mailbox that holds the copy.
      const freed = permanent.reduce((sum, row) => sum + Buffer.byteLength(`${row.subject}\n${row.body}`), 0);
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("DELETE FROM messages WHERE mailbox = ? AND id IN (?)", [owner, permanent.map((row) => String(row.id))]);
        const [boxes] = await connection.query<Row[]>("SELECT used_bytes, used_gb FROM mailboxes WHERE id = ? FOR UPDATE", [context.mailbox.id]);
        const box = boxes[0];
        const current = box && box.used_bytes !== null ? Number(box.used_bytes) : Math.round(Number(box?.used_gb ?? 0) * 1024 ** 3);
        const next = Math.max(current - freed, 0);
        await connection.query("UPDATE mailboxes SET used_bytes = ?, used_gb = ? WHERE id = ?", [
          next,
          Math.round((next / 1024 ** 3) * 10) / 10,
          context.mailbox.id,
        ]);
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      deleted = permanent.length;
    }
  } else {
    const label = cleanLabel(body.label);
    if (!label) return fail(400, "label must be 1 to 40 letters, numbers, spaces, dots, dashes, or underscores");
    if (action === "label") await rememberLabel(context.user.id, label);
    for (const row of found) {
      const current = messageLabels(row.labels as string | string[] | null);
      const next = action === "label" ? [...new Set([...current, label])] : current.filter((item) => item !== label);
      if (next.length > 20) return fail(400, "A message can have at most 20 labels");
      await pool.query("UPDATE messages SET labels = ?, updated_at = ? WHERE id = ? AND mailbox = ?", [
        next.length ? JSON.stringify(next) : null,
        now,
        row.id,
        owner,
      ]);
    }
  }

  return Response.json({
    success: true,
    message: "Messages updated",
    action,
    updated: foundIds.length - deleted,
    deletedPermanently: deleted,
    notFound: ids.filter((id) => !foundIds.includes(id)),
  });
}

/** POST /mail/update for real mail on the mail server. Same rules and response as the database version. */
async function updateServerMail(owner: string, ids: string[], action: MailAction, body: JsonBody, userId: string) {
  const pool = getPool();
  try {
    const found = await findMessages(owner, ids);
    if (!found.length) return fail(404, "No matching messages were found in this mailbox");
    const foundIds = found.map((item) => item.id);
    const respond = (updated: number, deleted: number) =>
      Response.json({
        success: true,
        message: "Messages updated",
        action,
        updated,
        deletedPermanently: deleted,
        notFound: ids.filter((id) => !foundIds.includes(id)),
      });

    if (action === "label" || action === "unlabel") {
      const label = cleanLabel(body.label);
      if (!label) return fail(400, "label must be 1 to 40 letters, numbers, spaces, dots, dashes, or underscores");
      if (action === "unlabel") {
        await pool.query("DELETE FROM mail_labels WHERE mailbox = ? AND label = ? AND message_id IN (?)", [owner, label, foundIds]);
        return respond(foundIds.length, 0);
      }
      const [counts] = await pool.query<Row[]>(
        "SELECT message_id, COUNT(*) AS n FROM mail_labels WHERE mailbox = ? AND message_id IN (?) AND label <> ? GROUP BY message_id",
        [owner, foundIds, label],
      );
      if (counts.some((row) => Number(row.n) >= 20)) return fail(400, "A message can have at most 20 labels");
      const now = new Date();
      await rememberLabel(userId, label);
      for (const id of foundIds) {
        await pool.query("INSERT IGNORE INTO mail_labels (mailbox, message_id, label, created_at) VALUES (?, ?, ?, ?)", [owner, id, label, now]);
      }
      return respond(foundIds.length, 0);
    }

    let folder: FolderRef | undefined;
    if (action === "move") {
      const requested = text(body.folder, 64);
      folder = (FOLDERS.includes(requested.toLowerCase() as Folder) ? requested.toLowerCase() : requested) as FolderRef;
      if (!FOLDERS.includes(folder as Folder) && !isCustomFolder(folder)) return fail(400, "folder must be inbox, sent, drafts, trash, spam, or a custom folder id");
    }
    const result = await updateMessages(owner, found, action as ServerMailAction, folder);
    if ("missingFolder" in result && result.missingFolder) return fail(404, "Folder was not found");
    if ("refused" in result && result.refused && folder) return fail(400, `Only your own messages can be moved to ${FOLDER_NAMES[folder as Folder] ?? "that folder"}`);
    if (result.deleted) {
      const gone = found.filter((item) => item.folder === "trash").map((item) => item.id);
      await pool.query("DELETE FROM mail_labels WHERE mailbox = ? AND message_id IN (?)", [owner, gone]);
    }
    return respond(result.updated, result.deleted);
  } catch (error) {
    const failure = mailServerError(error);
    return Response.json(failure.body, { status: failure.status });
  }
}

/** Adds a label to the employee's label list if it is not there yet. */
export async function rememberLabel(userId: string, name: string) {
  const now = new Date();
  await getPool().query(
    "INSERT IGNORE INTO webmail_labels (id, user_id, name, color, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
    [newId("lbl"), userId, name, now, now],
  );
}

/* --------------------------------------------------------------- contacts */

function presentContact(row: Row) {
  return {
    contactId: row.id,
    id: row.id,
    name: row.name,
    email: row.email ?? null,
    phone: row.phone ?? null,
    organization: row.organization ?? null,
    notes: row.notes ?? null,
    favorite: Boolean(row.favorite),
    createdAt: iso(row.created_at as Date),
    updatedAt: iso(row.updated_at as Date),
  };
}

function contactFields(body: JsonBody, existing?: Row) {
  const pick = (key: string, max: number) => (body[key] === undefined ? ((existing?.[key] as string | null | undefined) ?? "") : text(body[key], max));
  const email = pick("email", 160).toLowerCase();
  const phone = pick("phone", 20);
  let name = pick("name", 120).replace(/\s+/g, " ");
  if (email && !validEmail(email)) return { error: "email must be a valid email" };
  if (phone && !validPhone(phone)) return { error: "phone must be a valid phone number" };
  if (!name && !email) return { error: "name or email is required" };
  if (!name) name = email;
  const favorite = body.favorite === undefined ? Boolean(existing?.favorite) : body.favorite === true;
  return {
    name,
    email: email || null,
    phone: phone || null,
    organization: pick("organization", 120) || null,
    notes: pick("notes", 2000) || null,
    favorite: favorite ? 1 : 0,
  };
}

export async function listContacts(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const { limit, offset, params } = paging(request, 100, 500);
  const q = text(params.get("q"), 120);
  const where = ["user_id = ?"];
  const values: unknown[] = [context.user.id];
  if (q) {
    where.push("(name LIKE ? OR email LIKE ? OR organization LIKE ?)");
    values.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (params.get("favorite") === "true") where.push("favorite = 1");
  const pool = getPool();
  const [count] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM contacts WHERE ${where.join(" AND ")}`, values);
  const [rows] = await pool.query<Row[]>(
    `SELECT * FROM contacts WHERE ${where.join(" AND ")} ORDER BY favorite DESC, name ASC LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );
  return Response.json({ success: true, total: Number(count[0]?.n ?? 0), limit, offset, contacts: rows.map(presentContact) });
}

async function duplicateContact(userId: string, email: string | null, exceptId = "") {
  if (!email) return false;
  const [rows] = await getPool().query<Row[]>("SELECT id FROM contacts WHERE user_id = ? AND email = ? AND id <> ? LIMIT 1", [userId, email, exceptId]);
  return rows.length > 0;
}

export async function createContact(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const fields = contactFields(parsed.body);
  if ("error" in fields) return fail(400, String(fields.error));
  const pool = getPool();
  const [count] = await pool.query<Row[]>("SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?", [context.user.id]);
  if (Number(count[0]?.n ?? 0) >= 5000) return fail(409, "Contact limit reached (5000)");
  if (await duplicateContact(context.user.id, fields.email)) return fail(409, "A contact with this email already exists");
  const now = new Date();
  const id = newId("con");
  await pool.query(
    `INSERT INTO contacts (id, user_id, company_id, name, email, phone, organization, notes, favorite, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, context.user.id, context.company.id, fields.name, fields.email, fields.phone, fields.organization, fields.notes, fields.favorite, now, now],
  );
  const [rows] = await pool.query<Row[]>("SELECT * FROM contacts WHERE id = ? LIMIT 1", [id]);
  return Response.json({ success: true, message: "Contact added", contact: presentContact(rows[0]) }, { status: 201 });
}

async function ownContact(userId: string, id: string) {
  const [rows] = await getPool().query<Row[]>("SELECT * FROM contacts WHERE id = ? AND user_id = ? LIMIT 1", [id.slice(0, 40), userId]);
  return rows[0] ?? null;
}

export async function updateContact(request: Request, id: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const existing = await ownContact(context.user.id, id);
  if (!existing) return fail(404, "Contact not found");
  const fields = contactFields(parsed.body, existing);
  if ("error" in fields) return fail(400, String(fields.error));
  if (await duplicateContact(context.user.id, fields.email, String(existing.id))) return fail(409, "A contact with this email already exists");
  await getPool().query(
    "UPDATE contacts SET name = ?, email = ?, phone = ?, organization = ?, notes = ?, favorite = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    [fields.name, fields.email, fields.phone, fields.organization, fields.notes, fields.favorite, new Date(), existing.id, context.user.id],
  );
  const updated = await ownContact(context.user.id, String(existing.id));
  return Response.json({ success: true, message: "Contact updated", contact: presentContact(updated as Row) });
}

export async function deleteContact(request: Request, id: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const existing = await ownContact(context.user.id, id);
  if (!existing) return fail(404, "Contact not found");
  await getPool().query("DELETE FROM contacts WHERE id = ? AND user_id = ?", [existing.id, context.user.id]);
  return Response.json({ success: true, message: "Contact deleted", contactId: existing.id });
}

/* --------------------------------------------------------------- calendar */

function presentEvent(row: Row) {
  return {
    eventId: row.id,
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    location: row.location ?? null,
    startAt: iso(row.start_at as Date),
    endAt: iso(row.end_at as Date),
    allDay: Boolean(row.all_day),
    color: row.color ?? null,
    attendees: attendeesOf(row.attendees),
    createdAt: iso(row.created_at as Date),
    updatedAt: iso(row.updated_at as Date),
  };
}

const DEFAULT_ZONE = "Asia/Kolkata";

/** A usable IANA timezone name, or the default (India). */
function validZone(zone: unknown) {
  if (typeof zone !== "string" || !zone) return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_ZONE;
  }
}

/** The employee's timezone from their settings (default India). */
async function userZone(userId: string) {
  try {
    const [rows] = await getPool().query<Row[]>("SELECT preferences FROM user_settings WHERE user_id = ? LIMIT 1", [userId]);
    const stored = parseJsonColumn<Record<string, unknown>>(rows[0]?.preferences, {});
    return validZone(stored?.timezone);
  } catch {
    return DEFAULT_ZONE;
  }
}

/** Milliseconds the zone is ahead of UTC at the given moment. */
function zoneOffset(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(at / 1000) * 1000;
}

/**
 * Dates with an offset or "Z" are taken exactly as sent. A date or time WITHOUT a timezone (for example
 * "2026-12-10T22:00" or "2026-12-10") is the user's own wall-clock time in their timezone, not the server's (UTC).
 */
function parseDate(value: unknown, zone = DEFAULT_ZONE) {
  if (typeof value !== "string" || !value.trim()) return null;
  const input = value.trim();
  const wall = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(input);
  if (wall) {
    const [year, month, day, hour, minute, second] = [wall[1], wall[2], wall[3], wall[4] ?? "0", wall[5] ?? "0", wall[6] ?? "0"].map(Number);
    const millis = wall[7] ? Number(wall[7].padEnd(3, "0")) : 0;
    const local = Date.UTC(year, month - 1, day, hour, minute, second, millis);
    const check = new Date(local);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null;
    const first = local - zoneOffset(zone, local);
    return new Date(local - zoneOffset(zone, first));
  }
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

function eventFields(body: JsonBody, existing: Row | undefined, zone: string) {
  const title = body.title === undefined ? String(existing?.title ?? "") : text(body.title, 200);
  if (!title) return { error: "title is required" };
  const startAt = body.startAt === undefined && existing ? (existing.start_at as Date) : parseDate(body.startAt, zone);
  const endAt = body.endAt === undefined && existing ? (existing.end_at as Date) : parseDate(body.endAt, zone);
  if (!startAt || !endAt) return { error: "startAt and endAt must be ISO dates, for example 2026-12-01T10:00:00+05:30 (without an offset, your own timezone is used)" };
  if (endAt.getTime() < startAt.getTime()) return { error: "endAt must be after startAt" };
  if (endAt.getTime() - startAt.getTime() > 366 * 24 * 60 * 60 * 1000) return { error: "An event can last at most one year" };
  const color = body.color === undefined ? ((existing?.color as string | null | undefined) ?? "") : text(body.color, 20);
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return { error: "color must be a hex colour like #2563eb" };
  return {
    title,
    description: (body.description === undefined ? ((existing?.description as string | null) ?? "") : text(body.description, 5000)) || null,
    location: (body.location === undefined ? ((existing?.location as string | null) ?? "") : text(body.location, 200)) || null,
    startAt,
    endAt,
    allDay: (body.allDay === undefined ? Boolean(existing?.all_day) : body.allDay === true) ? 1 : 0,
    color: color || null,
  };
}

/** GET ?from=ISO&to=ISO returns events that overlap the range. Without a range it returns the next 500 events from 30 days ago. */
export async function listEvents(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const params = new URL(request.url).searchParams;
  const zone = await userZone(context.user.id);
  const from = params.get("from") ? parseDate(params.get("from"), zone) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const to = params.get("to") ? parseDate(params.get("to"), zone) : null;
  if (!from || (params.get("to") && !to)) return fail(400, "from and to must be ISO dates");
  const where = ["user_id = ?", "end_at >= ?"];
  const values: unknown[] = [context.user.id, from];
  if (to) {
    where.push("start_at <= ?");
    values.push(to);
  }
  const [rows] = await getPool().query<Row[]>(`SELECT * FROM calendar_events WHERE ${where.join(" AND ")} ORDER BY start_at ASC LIMIT 500`, values);
  return Response.json({ success: true, count: rows.length, events: rows.map(presentEvent) });
}

export async function createEvent(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const fields = eventFields(parsed.body, undefined, await userZone(context.user.id));
  if ("error" in fields) return fail(400, String(fields.error));
  const attendees = parseAttendees(parsed.body.attendees, context.mailbox.email);
  if (!attendees) return fail(400, "attendees must be a list of up to 50 valid email addresses");
  const pool = getPool();
  // The same event (same title, start, end and all-day flag) is never created twice for one person. This stops a
  // panel that saves again on every refresh from filling the calendar, and from sending the invitations again.
  const [same] = await pool.query<Row[]>(
    "SELECT * FROM calendar_events WHERE user_id = ? AND title = ? AND start_at = ? AND end_at = ? AND all_day = ? ORDER BY created_at ASC LIMIT 1",
    [context.user.id, fields.title, fields.startAt, fields.endAt, fields.allDay],
  );
  if (same[0]) {
    return Response.json({ success: true, message: "This event already exists", duplicate: true, event: presentEvent(same[0]), invitations: { status: "none", invited: [], cancelled: [] } });
  }
  const [count] = await pool.query<Row[]>("SELECT COUNT(*) AS n FROM calendar_events WHERE user_id = ?", [context.user.id]);
  if (Number(count[0]?.n ?? 0) >= 10000) return fail(409, "Calendar limit reached (10000 events)");
  const now = new Date();
  const id = newId("evt");
  await pool.query(
    `INSERT INTO calendar_events (id, user_id, company_id, title, description, location, start_at, end_at, all_day, color, attendees, sequence, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [id, context.user.id, context.company.id, fields.title, fields.description, fields.location, fields.startAt, fields.endAt, fields.allDay, fields.color, attendees.length ? JSON.stringify(attendees) : null, now, now],
  );
  const [rows] = await pool.query<Row[]>("SELECT * FROM calendar_events WHERE id = ? LIMIT 1", [id]);
  const invitations = await notifyAttendees(organizerOf(context), inviteEvent(rows[0]), { invite: attendees, inviteKind: "new", cancel: [], everyone: attendees });
  return Response.json({ success: true, message: "Event created", event: presentEvent(rows[0]), invitations }, { status: 201 });
}

function organizerOf(context: { user: { name: string }; mailbox: { email: string } }) {
  return { email: context.mailbox.email, name: context.user.name || "" };
}

function inviteEvent(row: Row): InviteEvent {
  return {
    id: String(row.id),
    title: String(row.title),
    description: (row.description as string | null) ?? null,
    location: (row.location as string | null) ?? null,
    startAt: row.start_at as Date,
    endAt: row.end_at as Date,
    allDay: Boolean(row.all_day),
    sequence: Number(row.sequence ?? 0),
  };
}

async function ownEvent(userId: string, id: string) {
  const [rows] = await getPool().query<Row[]>("SELECT * FROM calendar_events WHERE id = ? AND user_id = ? LIMIT 1", [id.slice(0, 40), userId]);
  return rows[0] ?? null;
}

export async function updateEvent(request: Request, id: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 20_000);
  if ("error" in parsed) return parsed.error;
  const existing = await ownEvent(context.user.id, id);
  if (!existing) return fail(404, "Event not found");
  const fields = eventFields(parsed.body, existing, await userZone(context.user.id));
  if ("error" in fields) return fail(400, String(fields.error));
  const before = attendeesOf(existing.attendees);
  const attendees = parsed.body.attendees === undefined ? before : parseAttendees(parsed.body.attendees, context.mailbox.email);
  if (!attendees) return fail(400, "attendees must be a list of up to 50 valid email addresses");
  if (parsed.body.resendInvitations !== undefined && typeof parsed.body.resendInvitations !== "boolean") return fail(400, "resendInvitations must be true or false");
  const time = (value: unknown) => new Date(value as Date).getTime();
  const detailsChanged =
    fields.title !== existing.title ||
    (fields.description ?? null) !== (existing.description ?? null) ||
    (fields.location ?? null) !== (existing.location ?? null) ||
    time(fields.startAt) !== time(existing.start_at) ||
    time(fields.endAt) !== time(existing.end_at) ||
    Boolean(fields.allDay) !== Boolean(existing.all_day);
  const added = attendees.filter((email) => !before.includes(email));
  const removed = before.filter((email) => !attendees.includes(email));
  const resend = parsed.body.resendInvitations === true;
  // Everyone gets the update when the details change (or on request); otherwise only newly added people are invited.
  const invite = detailsChanged || resend ? attendees : added;
  const sequence = Number(existing.sequence ?? 0) + (detailsChanged || removed.length ? 1 : 0);
  await getPool().query(
    `UPDATE calendar_events SET title = ?, description = ?, location = ?, start_at = ?, end_at = ?, all_day = ?, color = ?, attendees = ?, sequence = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
    [fields.title, fields.description, fields.location, fields.startAt, fields.endAt, fields.allDay, fields.color, attendees.length ? JSON.stringify(attendees) : null, sequence, new Date(), existing.id, context.user.id],
  );
  const updated = (await ownEvent(context.user.id, String(existing.id))) as Row;
  const invitations = await notifyAttendees(organizerOf(context), inviteEvent(updated), {
    invite,
    inviteKind: detailsChanged || resend ? "updated" : "new",
    cancel: removed,
    everyone: attendees,
  });
  return Response.json({ success: true, message: "Event updated", event: presentEvent(updated), invitations });
}

export async function deleteEvent(request: Request, id: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const existing = await ownEvent(context.user.id, id);
  if (!existing) return fail(404, "Event not found");
  await getPool().query("DELETE FROM calendar_events WHERE id = ? AND user_id = ?", [existing.id, context.user.id]);
  const attendees = attendeesOf(existing.attendees);
  const invitations = await notifyAttendees(
    organizerOf(context),
    { ...inviteEvent(existing), sequence: Number(existing.sequence ?? 0) + 1 },
    { invite: [], inviteKind: "updated", cancel: attendees, everyone: attendees },
  );
  return Response.json({ success: true, message: "Event deleted", eventId: existing.id, invitations });
}

/* --------------------------------------------------------------- settings */

type PreferenceRule = { kind: "choice"; options: string[]; fallback: string } | { kind: "boolean"; fallback: boolean } | { kind: "integer"; min: number; max: number; fallback: number } | { kind: "string"; max: number; fallback: string };

const PREFERENCES: Record<string, PreferenceRule> = {
  theme: { kind: "choice", options: ["system", "light", "dark"], fallback: "system" },
  pageSize: { kind: "integer", min: 10, max: 100, fallback: 25 },
  readingPane: { kind: "choice", options: ["right", "bottom", "off"], fallback: "right" },
  timezone: { kind: "string", max: 64, fallback: "Asia/Kolkata" },
  signatureOnReplies: { kind: "boolean", fallback: true },
  desktopNotifications: { kind: "boolean", fallback: false },
  markReadOnOpen: { kind: "boolean", fallback: true },
  conversationView: { kind: "boolean", fallback: false },
};

function checkPreference(rule: PreferenceRule, value: unknown) {
  switch (rule.kind) {
    case "choice":
      return typeof value === "string" && rule.options.includes(value);
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value) && (value as number) >= rule.min && (value as number) <= rule.max;
    case "string":
      return typeof value === "string" && value.trim().length > 0 && value.trim().length <= rule.max;
  }
}

async function loadSettings(userId: string) {
  const [rows] = await getPool().query<Row[]>("SELECT signature, preferences, updated_at FROM user_settings WHERE user_id = ? LIMIT 1", [userId]);
  const row = rows[0];
  const stored = parseJsonColumn<Record<string, unknown>>(row?.preferences, {});
  const preferences: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(PREFERENCES)) {
    preferences[key] = stored && checkPreference(rule, stored[key]) ? stored[key] : rule.fallback;
  }
  return {
    signature: (row?.signature as string | null | undefined) ?? "",
    preferences,
    vacation: normalizeVacation(stored?.vacation),
    updatedAt: iso(row?.updated_at as Date | undefined),
  };
}

const NO_VACATION: Vacation = { enabled: false, subject: "", message: "", fromDate: null, toDate: null };

function normalizeVacation(value: unknown): Vacation {
  if (!value || typeof value !== "object") return { ...NO_VACATION };
  const item = value as Record<string, unknown>;
  return {
    enabled: item.enabled === true,
    subject: typeof item.subject === "string" ? item.subject : "",
    message: typeof item.message === "string" ? item.message : "",
    fromDate: typeof item.fromDate === "string" ? item.fromDate : null,
    toDate: typeof item.toDate === "string" ? item.toDate : null,
  };
}

/** body.vacation: { "enabled": true, "subject": "Out of office", "message": "...", "fromDate"?: "2026-12-20", "toDate"?: "2026-12-31" } */
function parseVacation(value: unknown, current: Vacation): Vacation | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "vacation must be an object";
  const item = value as Record<string, unknown>;
  const next = { ...current };
  if (item.enabled !== undefined) {
    if (typeof item.enabled !== "boolean") return "vacation.enabled must be true or false";
    next.enabled = item.enabled;
  }
  if (item.subject !== undefined) {
    if (typeof item.subject !== "string" || item.subject.length > 200) return "vacation.subject must be text up to 200 characters";
    next.subject = item.subject.trim();
  }
  if (item.message !== undefined) {
    if (typeof item.message !== "string" || item.message.length > 5000) return "vacation.message must be text up to 5000 characters";
    next.message = item.message;
  }
  for (const key of ["fromDate", "toDate"] as const) {
    if (item[key] === undefined) continue;
    if (item[key] === null || item[key] === "") {
      next[key] = null;
      continue;
    }
    const day = String(item[key]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T00:00:00Z`).getTime())) return `vacation.${key} must be a date like 2026-12-31`;
    next[key] = day;
  }
  if (next.fromDate && next.toDate && next.fromDate > next.toDate) return "vacation.toDate must be on or after fromDate";
  if (next.enabled && !next.message.trim()) return "vacation.message is required when the auto-reply is on";
  return next;
}

export async function getSettings(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const settings = await loadSettings(context.user.id);
  return Response.json({ success: true, displayName: context.user.name, email: context.user.email, ...settings });
}

/** body: { "displayName"?: "Priya Shah", "signature"?: "...", "preferences"?: { "theme": "dark", ... } } */
export async function putSettings(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 50_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  if (body.displayName === undefined && body.signature === undefined && body.preferences === undefined && body.vacation === undefined) {
    return fail(400, "Send displayName, signature, preferences, or vacation");
  }
  const current = await loadSettings(context.user.id);
  let signature = current.signature;
  if (body.signature !== undefined) {
    if (typeof body.signature !== "string" || body.signature.length > 5000) return fail(400, "signature must be text up to 5000 characters");
    signature = body.signature;
  }
  const preferences = { ...current.preferences };
  if (body.preferences !== undefined) {
    if (!body.preferences || typeof body.preferences !== "object" || Array.isArray(body.preferences)) return fail(400, "preferences must be an object");
    for (const [key, value] of Object.entries(body.preferences as JsonBody)) {
      const rule = PREFERENCES[key];
      if (!rule) return fail(400, `Unknown preference: ${key}`, { allowed: Object.keys(PREFERENCES) });
      if (!checkPreference(rule, value)) return fail(400, `Invalid value for ${key}`);
      preferences[key] = typeof value === "string" ? value.trim() : value;
    }
  }
  let vacation = current.vacation;
  if (body.vacation !== undefined) {
    const parsedVacation = parseVacation(body.vacation, current.vacation);
    if (typeof parsedVacation === "string") return fail(400, parsedVacation);
    vacation = parsedVacation;
    // The auto-reply runs on the mail server; apply it there first. If it refuses, nothing is saved.
    try {
      await syncMailRules(context.mailbox.email, { vacation });
    } catch (error) {
      console.error("[stalwart]", error);
      const detail = error instanceof StalwartError ? error.message : "The mail server could not set the auto-reply";
      return fail(502, `${detail}. Nothing was changed; try again in a moment.`);
    }
  }
  const pool = getPool();
  const now = new Date();
  if (body.displayName !== undefined) {
    const name = text(body.displayName, 120).replace(/\s+/g, " ");
    if (name.length < 2) return fail(400, "displayName must be at least 2 characters");
    await pool.query("UPDATE users SET name = ?, updated_at = ? WHERE id = ?", [name, now, context.user.id]);
  }
  await pool.query(
    `INSERT INTO user_settings (user_id, signature, preferences, updated_at) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE signature = VALUES(signature), preferences = VALUES(preferences), updated_at = VALUES(updated_at)`,
    [context.user.id, signature, JSON.stringify({ ...preferences, vacation }), now],
  );
  await audit(request, {
    userId: context.user.id,
    companyId: context.company.id,
    action: "webmail.settings_update",
    entityType: "user_settings",
    entityId: context.user.id,
    newValues: { fields: Object.keys(body) },
  });
  const [users] = await pool.query<Row[]>("SELECT name FROM users WHERE id = ? LIMIT 1", [context.user.id]);
  const saved = await loadSettings(context.user.id);
  return Response.json({ success: true, message: "Settings saved", displayName: users[0]?.name ?? context.user.name, email: context.user.email, ...saved });
}
