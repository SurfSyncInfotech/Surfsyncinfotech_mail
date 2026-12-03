/**
 * Webmail extras: custom folders and the label list.
 * Custom folders live on the mail server when it is connected, otherwise in the database.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { audit } from "@/lib/audit";
import { getPool } from "@/lib/db";
import { fail, iso, newId, readJson, text } from "@/lib/http";
import { mailServerError } from "@/lib/mail";
import { stalwartConfigured } from "@/lib/stalwart";
import { createCustomFolder, deleteCustomFolder, mailFolderCounts } from "@/lib/stalwart-mail";
import { databaseCustomFolders, employeeContext } from "@/lib/webmail";

type Row = RowDataPacket & Record<string, unknown>;

const RESERVED = ["inbox", "sent", "drafts", "trash", "spam", "junk", "deleted items", "sent items", "junk mail", "starred", "important"];
const MAX_FOLDERS = 50;
const MAX_LABELS = 100;

function folderName(value: unknown) {
  const name = text(value, 60).replace(/\s+/g, " ");
  if (!/^[\p{L}\p{N} _.&()-]{1,60}$/u.test(name)) return "";
  return name;
}

function labelName(value: unknown) {
  const label = text(value, 40).replace(/\s+/g, " ");
  return /^[\p{L}\p{N} _.-]{1,40}$/u.test(label) ? label : "";
}

function labelColor(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const color = text(value, 20);
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : "invalid";
}

function asResponse(result: { status: number; body: unknown }) {
  return Response.json(result.body, { status: result.status });
}

/* ------------------------------------------------------------ custom folders */

/** GET /api/webmail/folders/custom */
export async function listCustomFolders(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  if (stalwartConfigured()) {
    try {
      const counts = await mailFolderCounts(context.mailbox.email);
      return Response.json({ success: true, count: counts.custom.length, folders: counts.custom });
    } catch (error) {
      return asResponse(mailServerError(error));
    }
  }
  const folders = await databaseCustomFolders(context.mailbox.email);
  return Response.json({ success: true, count: folders.length, folders });
}

/** POST /api/webmail/folders/custom  body: { "name": "Projects" } */
export async function createFolder(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 5_000);
  if ("error" in parsed) return parsed.error;
  const name = folderName(parsed.body.name);
  if (!name) return fail(400, "name must be 1 to 60 letters, numbers, spaces, or . _ - & ( )");
  if (RESERVED.includes(name.toLowerCase())) return fail(409, "That name is used by a standard folder");
  if (stalwartConfigured()) {
    try {
      const counts = await mailFolderCounts(context.mailbox.email);
      if (counts.custom.length >= MAX_FOLDERS) return fail(409, `At most ${MAX_FOLDERS} folders`);
      const created = await createCustomFolder(context.mailbox.email, name);
      if ("exists" in created) return fail(409, "A folder with this name already exists");
      await audit(request, { userId: context.user.id, companyId: context.company.id, action: "webmail.folder_create", entityType: "folder", entityId: created.id, newValues: { name } });
      return Response.json({ success: true, message: "Folder created", folder: { id: created.id, name, total: 0, unread: 0 } }, { status: 201 });
    } catch (error) {
      return asResponse(mailServerError(error));
    }
  }
  const pool = getPool();
  const [existing] = await pool.query<Row[]>("SELECT id, name FROM webmail_folders WHERE mailbox = ?", [context.mailbox.email]);
  if (existing.length >= MAX_FOLDERS) return fail(409, `At most ${MAX_FOLDERS} folders`);
  if (existing.some((row) => String(row.name).toLowerCase() === name.toLowerCase())) return fail(409, "A folder with this name already exists");
  const id = newId("fld");
  await pool.query("INSERT INTO webmail_folders (id, mailbox, name, created_at) VALUES (?, ?, ?, ?)", [id, context.mailbox.email, name, new Date()]);
  await audit(request, { userId: context.user.id, companyId: context.company.id, action: "webmail.folder_create", entityType: "folder", entityId: id, newValues: { name } });
  return Response.json({ success: true, message: "Folder created", folder: { id, name, total: 0, unread: 0 } }, { status: 201 });
}

/** DELETE /api/webmail/folders/custom/{id} — its messages go back to the Inbox first. */
export async function deleteFolder(request: Request, folderId: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const id = folderId.slice(0, 64);
  if (stalwartConfigured()) {
    try {
      const result = await deleteCustomFolder(context.mailbox.email, id);
      if (!result) return fail(404, "Folder was not found");
      await audit(request, { userId: context.user.id, companyId: context.company.id, action: "webmail.folder_delete", entityType: "folder", entityId: id });
      return Response.json({ success: true, message: "Folder deleted. Its messages are in the Inbox.", folderId: id, movedToInbox: result.moved });
    } catch (error) {
      return asResponse(mailServerError(error));
    }
  }
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT id FROM webmail_folders WHERE id = ? AND mailbox = ? LIMIT 1", [id, context.mailbox.email]);
  if (!rows[0]) return fail(404, "Folder was not found");
  const [moved] = await pool.query<ResultSetHeader>(
    "UPDATE messages SET folder = 'inbox', folder_id = NULL, updated_at = ? WHERE mailbox = ? AND folder_id = ?",
    [new Date(), context.mailbox.email, id],
  );
  await pool.query("DELETE FROM webmail_folders WHERE id = ?", [id]);
  await audit(request, { userId: context.user.id, companyId: context.company.id, action: "webmail.folder_delete", entityType: "folder", entityId: id });
  return Response.json({ success: true, message: "Folder deleted. Its messages are in the Inbox.", folderId: id, movedToInbox: moved.affectedRows });
}

/* -------------------------------------------------------------------- labels */

function presentLabel(row: Row, total: number) {
  return { labelId: row.id, id: row.id, name: row.name, color: row.color ?? null, total, createdAt: iso(row.created_at as Date) };
}

/** Message counts per label for this mailbox. */
async function labelCounts(mailbox: string) {
  const pool = getPool();
  const counts = new Map<string, number>();
  if (stalwartConfigured()) {
    const [rows] = await pool.query<Row[]>("SELECT label, COUNT(*) AS n FROM mail_labels WHERE mailbox = ? GROUP BY label", [mailbox]);
    for (const row of rows) counts.set(String(row.label), Number(row.n));
    return counts;
  }
  const [rows] = await pool.query<Row[]>("SELECT labels FROM messages WHERE mailbox = ? AND labels IS NOT NULL", [mailbox]);
  for (const row of rows) {
    const list = typeof row.labels === "string" ? (JSON.parse(row.labels) as unknown) : row.labels;
    if (Array.isArray(list)) for (const item of list) if (typeof item === "string") counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

/** Renames (to a new name) or removes (to null) a label on every message of this mailbox. */
async function relabelMessages(mailbox: string, from: string, to: string | null) {
  const pool = getPool();
  if (to) {
    await pool.query("INSERT IGNORE INTO mail_labels (mailbox, message_id, label, created_at) SELECT mailbox, message_id, ?, created_at FROM mail_labels WHERE mailbox = ? AND label = ?", [to, mailbox, from]);
  }
  await pool.query("DELETE FROM mail_labels WHERE mailbox = ? AND label = ?", [mailbox, from]);
  // Mail kept in the database stores labels on the message itself.
  const [rows] = await pool.query<Row[]>("SELECT id, labels FROM messages WHERE mailbox = ? AND labels IS NOT NULL", [mailbox]);
  for (const row of rows) {
    const list = typeof row.labels === "string" ? (JSON.parse(row.labels) as unknown) : row.labels;
    if (!Array.isArray(list) || !list.includes(from)) continue;
    const next = [...new Set(list.filter((item): item is string => typeof item === "string" && item !== from).concat(to ? [to] : []))];
    await pool.query("UPDATE messages SET labels = ?, updated_at = ? WHERE id = ?", [next.length ? JSON.stringify(next) : null, new Date(), row.id]);
  }
}

/** GET /api/webmail/labels */
export async function listLabels(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const pool = getPool();
  const counts = await labelCounts(context.mailbox.email);
  // Labels already used on messages (for example before the list existed) are added to the list.
  for (const name of counts.keys()) if (labelName(name)) await pool.query(
    "INSERT IGNORE INTO webmail_labels (id, user_id, name, color, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)",
    [newId("lbl"), context.user.id, name, new Date(), new Date()],
  );
  const [rows] = await pool.query<Row[]>("SELECT id, name, color, created_at FROM webmail_labels WHERE user_id = ? ORDER BY name ASC", [context.user.id]);
  return Response.json({ success: true, count: rows.length, labels: rows.map((row) => presentLabel(row, counts.get(String(row.name)) ?? 0)) });
}

/** POST /api/webmail/labels  body: { "name": "Clients", "color"?: "#2563eb" } */
export async function createLabel(request: Request) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 5_000);
  if ("error" in parsed) return parsed.error;
  const name = labelName(parsed.body.name);
  if (!name) return fail(400, "name must be 1 to 40 letters, numbers, spaces, dots, dashes, or underscores");
  const color = labelColor(parsed.body.color);
  if (color === "invalid") return fail(400, "color must be a hex colour like #2563eb");
  const pool = getPool();
  const [existing] = await pool.query<Row[]>("SELECT id, name FROM webmail_labels WHERE user_id = ?", [context.user.id]);
  if (existing.some((row) => String(row.name).toLowerCase() === name.toLowerCase())) return fail(409, "A label with this name already exists");
  if (existing.length >= MAX_LABELS) return fail(409, `At most ${MAX_LABELS} labels`);
  const id = newId("lbl");
  const now = new Date();
  await pool.query("INSERT INTO webmail_labels (id, user_id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", [id, context.user.id, name, color ?? null, now, now]);
  const [rows] = await pool.query<Row[]>("SELECT id, name, color, created_at FROM webmail_labels WHERE id = ? LIMIT 1", [id]);
  return Response.json({ success: true, message: "Label created", label: presentLabel(rows[0], 0) }, { status: 201 });
}

/** The label id from the path, else ?id=, else the body's "id" or "labelId". */
function pickLabelId(request: Request, pathId: string | undefined, body: Record<string, unknown>) {
  const id = pathId || new URL(request.url).searchParams.get("id") || text(body.id, 40) || text(body.labelId, 40);
  return id ? id.slice(0, 40) : "";
}

/** PUT /api/webmail/labels (id in body or ?id=) or /api/webmail/labels/{id}  body: { "name"?, "color"? } — renaming updates every message. */
export async function updateLabel(request: Request, pathId?: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = await readJson(request, 5_000);
  if ("error" in parsed) return parsed.error;
  const labelId = pickLabelId(request, pathId, parsed.body);
  if (!labelId) return fail(400, "id is required");
  if (parsed.body.name === undefined && parsed.body.color === undefined) return fail(400, "Send name, color, or both");
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT id, name, color, created_at FROM webmail_labels WHERE id = ? AND user_id = ? LIMIT 1", [labelId, context.user.id]);
  const current = rows[0];
  if (!current) return fail(404, "Label was not found");
  const name = parsed.body.name === undefined ? String(current.name) : labelName(parsed.body.name);
  if (!name) return fail(400, "name must be 1 to 40 letters, numbers, spaces, dots, dashes, or underscores");
  const color = labelColor(parsed.body.color);
  if (color === "invalid") return fail(400, "color must be a hex colour like #2563eb");
  if (name !== current.name) {
    const [taken] = await pool.query<Row[]>("SELECT id FROM webmail_labels WHERE user_id = ? AND LOWER(name) = LOWER(?) AND id <> ? LIMIT 1", [context.user.id, name, current.id]);
    if (taken.length) return fail(409, "A label with this name already exists");
    await relabelMessages(context.mailbox.email, String(current.name), name);
  }
  await pool.query("UPDATE webmail_labels SET name = ?, color = ?, updated_at = ? WHERE id = ?", [name, color === undefined ? (current.color ?? null) : color, new Date(), current.id]);
  const [after] = await pool.query<Row[]>("SELECT id, name, color, created_at FROM webmail_labels WHERE id = ? LIMIT 1", [current.id]);
  const counts = await labelCounts(context.mailbox.email);
  return Response.json({ success: true, message: "Label updated", label: presentLabel(after[0], counts.get(name) ?? 0) });
}

/** DELETE /api/webmail/labels (id in body or ?id=) or /api/webmail/labels/{id} — removes the label from every message too. */
export async function deleteLabel(request: Request, pathId?: string) {
  const context = await employeeContext(request);
  if ("error" in context) return context.error;
  const parsed = pathId ? { body: {} } : await readJson(request, 5_000);
  if ("error" in parsed) return parsed.error;
  const labelId = pickLabelId(request, pathId, parsed.body);
  if (!labelId) return fail(400, "id is required");
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT id, name FROM webmail_labels WHERE id = ? AND user_id = ? LIMIT 1", [labelId, context.user.id]);
  const current = rows[0];
  if (!current) return fail(404, "Label was not found");
  await relabelMessages(context.mailbox.email, String(current.name), null);
  await pool.query("DELETE FROM webmail_labels WHERE id = ?", [current.id]);
  return Response.json({ success: true, message: "Label deleted", labelId: current.id });
}
