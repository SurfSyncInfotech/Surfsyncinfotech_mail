/**
 * Real mail for one employee, read and sent through Stalwart (JMAP).
 *
 * The admin login (server-only) acts on exactly one mailbox: the one belonging to the employee
 * who is signed in to our API. Callers must only pass the signed-in employee's own address.
 */
import { downloadBlob, findAccount, jmapCall, StalwartError, uploadBlob } from "@/lib/stalwart";

export const MAIL_FOLDERS = ["inbox", "sent", "drafts", "trash", "spam"] as const;
export type MailFolder = (typeof MAIL_FOLDERS)[number];
/** A standard folder name, or a custom folder id ("srv_" + the mail server's folder id). */
export type FolderRef = MailFolder | `srv_${string}`;

/** Stalwart folder roles for our folder names. "spam" is Stalwart's "junk". */
const ROLE_OF: Record<MailFolder, string> = { inbox: "inbox", sent: "sent", drafts: "drafts", trash: "trash", spam: "junk" };
const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission", "urn:ietf:params:jmap:quota"];
const CUSTOM_PREFIX = "srv_";

type Address = { name?: string | null; email?: string | null };
type Email = {
  id: string;
  from?: Address[] | null;
  to?: Address[] | null;
  cc?: Address[] | null;
  bcc?: Address[] | null;
  subject?: string | null;
  receivedAt?: string;
  sentAt?: string | null;
  keywords?: Record<string, boolean>;
  mailboxIds?: Record<string, boolean>;
  preview?: string;
  size?: number;
  hasAttachment?: boolean;
  attachments?: { blobId?: string; name?: string | null; type?: string; size?: number }[];
  textBody?: { partId?: string; type?: string }[];
  htmlBody?: { partId?: string; type?: string }[];
  bodyValues?: Record<string, { value?: string }>;
};

/** Thrown when the employee's mailbox does not exist on the mail server yet (an older mailbox not linked). */
export class MailboxNotLinkedError extends StalwartError {}

type MailboxContext = {
  accountId: string;
  folderIds: Record<MailFolder, string>;
  folderOf: Map<string, MailFolder>;
  custom: Map<string, string>; // mail server folder id -> name
};
const contexts = new Map<string, { value: MailboxContext; expires: number }>();
const CONTEXT_TTL_MS = 10 * 60 * 1000;

/** The employee's Stalwart account id and folder ids (cached for 10 minutes; refreshed after our own folder changes). */
async function mailbox(email: string): Promise<MailboxContext> {
  const key = email.toLowerCase();
  const cached = contexts.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const account = await findAccount(key);
  if (!account) {
    throw new MailboxNotLinkedError("This mailbox is not connected to the mail server yet. Ask your company admin to reset its password once.");
  }
  const [got] = await jmapCall(USING, [["Mailbox/get", { accountId: account.id, ids: null, properties: ["role", "name"] }, "m"]]);
  const list = (got.list as { id: string; role?: string | null; name?: string }[]) ?? [];
  const folderIds = {} as Record<MailFolder, string>;
  const folderOf = new Map<string, MailFolder>();
  for (const folder of MAIL_FOLDERS) {
    const box = list.find((item) => item.role === ROLE_OF[folder]);
    if (!box) throw new StalwartError(`The mail server mailbox has no ${folder} folder`);
    folderIds[folder] = box.id;
    folderOf.set(box.id, folder);
  }
  const custom = new Map(list.filter((item) => !item.role).map((item) => [item.id, String(item.name ?? "")]));
  const value = { accountId: account.id, folderIds, folderOf, custom };
  contexts.set(key, { value, expires: Date.now() + CONTEXT_TTL_MS });
  return value;
}

/** Forget cached folder ids (after a mailbox or folder is created, deleted or recreated). */
export function forgetMailbox(email: string) {
  contexts.delete(email.toLowerCase());
}

/** Mail server folder id for a folder reference, or null when it does not exist. */
function serverFolderId(ctx: MailboxContext, folder: FolderRef) {
  if ((MAIL_FOLDERS as readonly string[]).includes(folder)) return ctx.folderIds[folder as MailFolder];
  const id = folder.slice(CUSTOM_PREFIX.length);
  return folder.startsWith(CUSTOM_PREFIX) && ctx.custom.has(id) ? id : null;
}

export function isCustomFolder(value: string): value is `srv_${string}` {
  return value.startsWith(CUSTOM_PREFIX) && value.length > CUSTOM_PREFIX.length && value.length <= 64;
}

function addresses(list: Address[] | null | undefined) {
  return (list ?? []).map((item) => String(item.email ?? "")).filter(Boolean).join(", ");
}

function folderOfEmail(ctx: MailboxContext, email: Email): FolderRef | "other" {
  for (const id of Object.keys(email.mailboxIds ?? {})) {
    const folder = ctx.folderOf.get(id);
    if (folder) return folder;
    if (ctx.custom.has(id)) return `${CUSTOM_PREFIX}${id}`;
  }
  return "other";
}

function present(ctx: MailboxContext, email: Email, labels: string[]) {
  const keywords = email.keywords ?? {};
  return {
    messageId: email.id,
    folder: folderOfEmail(ctx, email),
    from: addresses(email.from),
    to: addresses(email.to),
    subject: email.subject ?? "",
    createdAt: email.receivedAt ?? email.sentAt ?? null,
    isRead: Boolean(keywords.$seen),
    isStarred: Boolean(keywords.$flagged),
    isImportant: Boolean(keywords.$important),
    labels,
    preview: email.preview ?? "",
    hasAttachment: Boolean(email.hasAttachment),
  };
}

const LIST_PROPERTIES = ["id", "from", "to", "subject", "receivedAt", "sentAt", "keywords", "mailboxIds", "preview", "size", "hasAttachment"];

/* -------------------------------------------------------------------- reads */

export async function mailFolderCounts(email: string) {
  forgetMailbox(email); // folder list may have changed in a mail app
  const ctx = await mailbox(email);
  const notTrash = { inMailboxOtherThan: [ctx.folderIds.trash] };
  const [boxes, starred, important] = await jmapCall(USING, [
    ["Mailbox/get", { accountId: ctx.accountId, ids: null, properties: ["role", "name", "totalEmails", "unreadEmails"] }, "m"],
    ["Email/query", { accountId: ctx.accountId, filter: { operator: "AND", conditions: [{ hasKeyword: "$flagged" }, notTrash] }, calculateTotal: true, limit: 1 }, "s"],
    ["Email/query", { accountId: ctx.accountId, filter: { operator: "AND", conditions: [{ hasKeyword: "$important" }, notTrash] }, calculateTotal: true, limit: 1 }, "i"],
  ]);
  const list = (boxes.list as { id: string; role?: string | null; name?: string; totalEmails?: number; unreadEmails?: number }[]) ?? [];
  const byId = new Map(list.map((box) => [box.id, box]));
  const folders = Object.fromEntries(
    MAIL_FOLDERS.map((folder) => {
      const box = byId.get(ctx.folderIds[folder]);
      return [folder, { total: Number(box?.totalEmails ?? 0), unread: Number(box?.unreadEmails ?? 0) }];
    }),
  ) as Record<MailFolder, { total: number; unread: number }>;
  const custom = list
    .filter((box) => !box.role)
    .map((box) => ({ id: `${CUSTOM_PREFIX}${box.id}`, name: String(box.name ?? ""), total: Number(box.totalEmails ?? 0), unread: Number(box.unreadEmails ?? 0) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { folders, custom, starred: Number(starred.total ?? 0), important: Number(important.total ?? 0) };
}

export async function listMessages(email: string, folder: FolderRef, options: { limit: number; position: number }, labelsOf: (ids: string[]) => Promise<Map<string, string[]>>) {
  const ctx = await mailbox(email);
  let folderId = serverFolderId(ctx, folder);
  if (!folderId && isCustomFolder(folder)) {
    forgetMailbox(email);
    folderId = serverFolderId(await mailbox(email), folder);
  }
  if (!folderId) return null;
  const [query, got] = await jmapCall(USING, [
    [
      "Email/query",
      {
        accountId: ctx.accountId,
        filter: { inMailbox: folderId },
        sort: [{ property: "receivedAt", isAscending: false }],
        position: options.position,
        limit: options.limit,
        calculateTotal: true,
      },
      "q",
    ],
    ["Email/get", { accountId: ctx.accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: LIST_PROPERTIES }, "g"],
  ]);
  const list = (got.list as Email[]) ?? [];
  const labels = await labelsOf(list.map((item) => item.id));
  const fresh = await mailbox(email);
  return { total: Number(query.total ?? list.length), messages: list.map((item) => present(fresh, item, labels.get(item.id) ?? [])) };
}

export async function readMessage(email: string, messageId: string, labelsOf: (ids: string[]) => Promise<Map<string, string[]>>) {
  const ctx = await mailbox(email);
  const [got] = await jmapCall(USING, [
    [
      "Email/get",
      {
        accountId: ctx.accountId,
        ids: [messageId],
        properties: [...LIST_PROPERTIES, "cc", "bcc", "attachments", "textBody", "htmlBody", "bodyValues"],
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
        maxBodyValueBytes: 2_000_000,
      },
      "g",
    ],
  ]);
  const item = ((got.list as Email[]) ?? [])[0];
  if (!item) return null;
  const values = item.bodyValues ?? {};
  const text = (item.textBody ?? []).map((part) => values[part.partId ?? ""]?.value ?? "").join("\n");
  const htmlParts = (item.htmlBody ?? []).filter((part) => part.type === "text/html");
  const html = htmlParts.map((part) => values[part.partId ?? ""]?.value ?? "").join("\n");
  const labels = await labelsOf([item.id]);
  const isDraft = Boolean(item.keywords?.$draft);
  return {
    ...present(ctx, item, labels.get(item.id) ?? []),
    cc: addresses(item.cc),
    ...(isDraft ? { bcc: addresses(item.bcc) } : {}),
    body: text,
    ...(html ? { bodyHtml: html } : {}),
    attachments: (item.attachments ?? []).map((part) => ({
      attachmentId: part.blobId ?? null,
      name: part.name ?? null,
      type: part.type ?? null,
      size: Number(part.size ?? 0),
    })),
  };
}

/**
 * One attachment of one message in the employee's OWN mailbox. The message is looked up inside their account only,
 * and the file must be one of that message's attachments, so another person's files can never be fetched.
 */
export async function downloadAttachment(email: string, messageId: string, attachmentId: string) {
  const ctx = await mailbox(email);
  const [got] = await jmapCall(USING, [["Email/get", { accountId: ctx.accountId, ids: [messageId], properties: ["attachments"] }, "g"]]);
  const item = ((got.list as Email[]) ?? [])[0];
  if (!item) return null;
  const part = (item.attachments ?? []).find((entry) => entry.blobId === attachmentId);
  if (!part?.blobId) return null;
  const name = (part.name || "attachment").replace(/[\\/\r\n"]/g, "_").slice(0, 200);
  const type = part.type || "application/octet-stream";
  const response = await downloadBlob(ctx.accountId, part.blobId, name, type);
  if (!response) return null;
  return { body: response.body as ReadableStream<Uint8Array>, name, type, size: Number(response.headers.get("content-length") ?? part.size ?? 0) };
}

/** Storage used and the mailbox limit, in bytes. */
export async function mailboxUsage(email: string) {
  const ctx = await mailbox(email);
  const [got] = await jmapCall(USING, [["Quota/get", { accountId: ctx.accountId, ids: null }, "q"]]);
  const quota = ((got.list as { resourceType?: string; scope?: string; used?: number; hardLimit?: number | null }[]) ?? []).find(
    (item) => item.resourceType === "octets" && item.scope === "account",
  );
  return { usedBytes: Number(quota?.used ?? 0), limitBytes: quota?.hardLimit ? Number(quota.hardLimit) : null };
}

/* -------------------------------------------------------------- custom folders */

export async function createCustomFolder(email: string, name: string) {
  forgetMailbox(email);
  const ctx = await mailbox(email);
  if ([...ctx.custom.values()].some((existing) => existing.toLowerCase() === name.toLowerCase())) return { exists: true as const };
  const [result] = await jmapCall(USING, [["Mailbox/set", { accountId: ctx.accountId, create: { f1: { name, parentId: null } } }, "f"]]);
  const created = (result.created as Record<string, { id: string }> | undefined)?.f1;
  const refused = (result.notCreated as Record<string, { description?: string; type?: string }> | undefined)?.f1;
  if (!created) throw new StalwartError(`The mail server refused the folder: ${refused?.description ?? refused?.type ?? "unknown reason"}`);
  forgetMailbox(email);
  return { id: `${CUSTOM_PREFIX}${created.id}`, name };
}

/** Deletes a custom folder after moving its messages back to the Inbox (nothing is lost). Returns how many moved. */
export async function deleteCustomFolder(email: string, folder: string) {
  forgetMailbox(email);
  const ctx = await mailbox(email);
  const id = serverFolderId(ctx, folder as FolderRef);
  if (!id || !isCustomFolder(folder)) return null;
  let moved = 0;
  for (;;) {
    const [query] = await jmapCall(USING, [["Email/query", { accountId: ctx.accountId, filter: { inMailbox: id }, limit: 200 }, "q"]]);
    const ids = (query.ids as string[]) ?? [];
    if (!ids.length) break;
    const [result] = await jmapCall(USING, [
      ["Email/set", { accountId: ctx.accountId, update: Object.fromEntries(ids.map((emailId) => [emailId, { mailboxIds: { [ctx.folderIds.inbox]: true } }])) }, "u"],
    ]);
    const refused = Object.values((result.notUpdated as Record<string, { description?: string }>) ?? {})[0];
    if (refused) throw new StalwartError(`The mail server refused to move the folder's messages: ${refused.description ?? "unknown reason"}`);
    moved += ids.length;
  }
  const [result] = await jmapCall(USING, [["Mailbox/set", { accountId: ctx.accountId, destroy: [id], onDestroyRemoveEmails: false }, "d"]]);
  const refused = (result.notDestroyed as Record<string, { description?: string; type?: string }> | undefined)?.[id];
  if (refused) throw new StalwartError(`The mail server refused to delete the folder: ${refused.description ?? refused.type ?? "unknown reason"}`);
  forgetMailbox(email);
  return { moved };
}

/* ------------------------------------------------------------------- updates */

export type MailAction = "read" | "unread" | "star" | "unstar" | "important" | "unimportant" | "move" | "delete" | "restore";

const KEYWORD_ACTIONS: Partial<Record<MailAction, [string, boolean]>> = {
  read: ["$seen", true],
  unread: ["$seen", false],
  star: ["$flagged", true],
  unstar: ["$flagged", false],
  important: ["$important", true],
  unimportant: ["$important", false],
};

/** Existing messages of this mailbox among the given ids (others are ignored). */
export async function findMessages(email: string, ids: string[]) {
  const ctx = await mailbox(email);
  const [got] = await jmapCall(USING, [["Email/get", { accountId: ctx.accountId, ids, properties: ["id", "from", "mailboxIds"] }, "g"]]);
  return ((got.list as Email[]) ?? []).map((item) => ({ id: item.id, folder: folderOfEmail(ctx, item), from: addresses(item.from).toLowerCase() }));
}

async function applySet(accountId: string, args: Record<string, unknown>) {
  const [result] = await jmapCall(USING, [["Email/set", { accountId, ...args }, "u"]]);
  const refused = { ...(result.notUpdated as object | undefined), ...(result.notDestroyed as object | undefined) } as Record<string, { description?: string; type?: string }>;
  const first = Object.values(refused)[0];
  if (first) throw new StalwartError(`The mail server refused the change: ${first.description ?? first.type ?? "unknown reason"}`);
}

/**
 * Applies a webmail action. Same rules as before: Sent and Drafts only take the user's own messages,
 * delete moves to Trash and deletes permanently from Trash, restore puts mail back in Inbox (or Sent if it was sent).
 * Returns how many were updated and how many were deleted permanently.
 */
export async function updateMessages(
  email: string,
  found: { id: string; folder: FolderRef | "other"; from: string }[],
  action: MailAction,
  targetFolder?: FolderRef,
) {
  let ctx = await mailbox(email);
  const owner = email.toLowerCase();
  const keyword = KEYWORD_ACTIONS[action];
  const moveTo = (folderId: string) => ({ mailboxIds: { [folderId]: true } });
  if (keyword) {
    const update = Object.fromEntries(found.map((item) => [item.id, { [`keywords/${keyword[0]}`]: keyword[1] ? true : null }]));
    await applySet(ctx.accountId, { update });
    return { updated: found.length, deleted: 0 };
  }
  if (action === "move" && targetFolder) {
    let folderId = serverFolderId(ctx, targetFolder);
    if (!folderId && isCustomFolder(targetFolder)) {
      forgetMailbox(email);
      ctx = await mailbox(email);
      folderId = serverFolderId(ctx, targetFolder);
    }
    if (!folderId) return { updated: 0, deleted: 0, missingFolder: true as const };
    const allowed = found.filter((item) => (targetFolder === "sent" || targetFolder === "drafts" ? item.from.split(", ").includes(owner) : true));
    if (!allowed.length) return { updated: 0, deleted: 0, refused: true as const };
    await applySet(ctx.accountId, { update: Object.fromEntries(allowed.map((item) => [item.id, moveTo(folderId)])) });
    return { updated: allowed.length, deleted: 0 };
  }
  if (action === "restore") {
    const inTrash = found.filter((item) => item.folder === "trash");
    if (inTrash.length) {
      await applySet(ctx.accountId, {
        update: Object.fromEntries(
          inTrash.map((item) => [item.id, moveTo(ctx.folderIds[item.from.split(", ").includes(owner) ? "sent" : "inbox"])]),
        ),
      });
    }
    return { updated: inTrash.length, deleted: 0 };
  }
  // delete
  const toTrash = found.filter((item) => item.folder !== "trash");
  const permanent = found.filter((item) => item.folder === "trash");
  if (toTrash.length) await applySet(ctx.accountId, { update: Object.fromEntries(toTrash.map((item) => [item.id, moveTo(ctx.folderIds.trash)])) });
  if (permanent.length) await applySet(ctx.accountId, { destroy: permanent.map((item) => item.id) });
  return { updated: toTrash.length, deleted: permanent.length };
}

/* ------------------------------------------------------- drafts, files, send */

export type Outgoing = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  name?: string;
  attachments?: { attachmentId: string; name: string; type: string }[];
};

/**
 * The message as stored. Bcc is kept only on drafts; on sent mail the Bcc recipients receive it through the
 * delivery envelope alone, so other recipients can never see them.
 */
function emailObject(ctx: MailboxContext, owner: string, message: Outgoing, sentAt: string, keepBcc = true) {
  return {
    mailboxIds: { [ctx.folderIds.drafts]: true },
    keywords: { $draft: true, $seen: true },
    from: [{ name: message.name || null, email: owner }],
    to: message.to.map((email) => ({ email })),
    ...(message.cc.length ? { cc: message.cc.map((email) => ({ email })) } : {}),
    ...(keepBcc && message.bcc.length ? { bcc: message.bcc.map((email) => ({ email })) } : {}),
    subject: message.subject,
    sentAt,
    bodyValues: { t: { value: message.text, charset: "utf-8" } },
    textBody: [{ partId: "t", type: "text/plain" }],
    ...(message.attachments?.length
      ? { attachments: message.attachments.map((file) => ({ blobId: file.attachmentId, name: file.name, type: file.type || "application/octet-stream", disposition: "attachment" })) }
      : {}),
  };
}

/** Is this id a draft in this mailbox's Drafts folder? */
async function isOwnDraft(ctx: MailboxContext, draftId: string) {
  const [got] = await jmapCall(USING, [["Email/get", { accountId: ctx.accountId, ids: [draftId], properties: ["mailboxIds", "keywords"] }, "g"]]);
  const item = ((got.list as Email[]) ?? [])[0];
  return Boolean(item && item.mailboxIds?.[ctx.folderIds.drafts]);
}

/** Saves (or replaces) a draft in the Drafts folder. Returns the draft's id. */
export async function saveDraft(email: string, message: Outgoing, replaceDraftId?: string) {
  const ctx = await mailbox(email);
  const owner = email.toLowerCase();
  if (replaceDraftId && !(await isOwnDraft(ctx, replaceDraftId))) return null;
  const savedAt = new Date().toISOString();
  const [created] = await jmapCall(USING, [["Email/set", { accountId: ctx.accountId, create: { d1: emailObject(ctx, owner, message, savedAt) } }, "e"]]);
  const draft = (created.created as Record<string, { id: string }> | undefined)?.d1;
  const refused = (created.notCreated as Record<string, { description?: string; type?: string }> | undefined)?.d1;
  if (!draft) throw new StalwartError(`The mail server refused the draft: ${refused?.description ?? refused?.type ?? "unknown reason"}`);
  if (replaceDraftId) await jmapCall(USING, [["Email/set", { accountId: ctx.accountId, destroy: [replaceDraftId] }, "d"]]).catch(() => undefined);
  return { draftId: draft.id, savedAt };
}

/** Uploads a file into the employee's mailbox so it can be attached when sending. */
export async function uploadAttachment(email: string, data: Uint8Array, contentType: string) {
  const ctx = await mailbox(email);
  const blob = await uploadBlob(ctx.accountId, data, contentType);
  return { attachmentId: blob.blobId, size: blob.size, type: blob.type };
}

/** Sends as the employee through Stalwart. The message is kept in their Sent folder; a used draft is removed. */
export async function sendMessage(email: string, message: Outgoing, draftId?: string) {
  const ctx = await mailbox(email);
  const owner = email.toLowerCase();
  if (draftId && !(await isOwnDraft(ctx, draftId))) return null;
  const [identities] = await jmapCall(USING, [["Identity/get", { accountId: ctx.accountId }, "i"]]);
  let identityId = ((identities.list as { id: string; email?: string }[]) ?? []).find((item) => String(item.email).toLowerCase() === owner)?.id;
  if (!identityId) {
    const [made] = await jmapCall(USING, [["Identity/set", { accountId: ctx.accountId, create: { i1: { name: message.name || owner, email: owner } } }, "i"]]);
    identityId = (made.created as Record<string, { id: string }> | undefined)?.i1?.id;
    if (!identityId) throw new StalwartError("The mail server could not set up the sender for this mailbox");
  }
  const sentAt = new Date().toISOString();
  const recipients = [...new Set([...message.to, ...message.cc, ...message.bcc])].map((address) => ({ email: address }));
  const [created, submitted] = await jmapCall(USING, [
    ["Email/set", { accountId: ctx.accountId, create: { e1: emailObject(ctx, owner, message, sentAt, false) } }, "e"],
    [
      "EmailSubmission/set",
      {
        accountId: ctx.accountId,
        create: { s1: { identityId, emailId: "#e1", envelope: { mailFrom: { email: owner }, rcptTo: recipients } } },
        onSuccessUpdateEmail: {
          "#s1": { [`mailboxIds/${ctx.folderIds.drafts}`]: null, [`mailboxIds/${ctx.folderIds.sent}`]: true, "keywords/$draft": null },
        },
      },
      "s",
    ],
  ]);
  const sent = (created.created as Record<string, { id: string }> | undefined)?.e1;
  const refusedEmail = (created.notCreated as Record<string, { description?: string; type?: string }> | undefined)?.e1;
  if (!sent) throw new StalwartError(`The mail server refused the message: ${refusedEmail?.description ?? refusedEmail?.type ?? "unknown reason"}`);
  const refusedSend = (submitted.notCreated as Record<string, { description?: string; type?: string }> | undefined)?.s1;
  if (refusedSend) {
    // Not sent: remove the copy so nothing half-done is left behind.
    await jmapCall(USING, [["Email/set", { accountId: ctx.accountId, destroy: [sent.id] }, "d"]]).catch(() => undefined);
    throw new StalwartError(`The mail server did not send the message: ${refusedSend.description ?? refusedSend.type ?? "unknown reason"}`);
  }
  if (draftId) await jmapCall(USING, [["Email/set", { accountId: ctx.accountId, destroy: [draftId] }, "d"]]).catch(() => undefined);
  return { messageId: sent.id, createdAt: sentAt };
}
