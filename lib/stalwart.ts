/**
 * Stalwart mail server (version 1.x) management through its JMAP API.
 *
 * The API reaches Stalwart's private management port on the same server (for example
 * http://127.0.0.1:18080) with the Stalwart admin login. Nothing here is reachable from a browser.
 *
 * Turned on only when STALWART_SYNC=on and the admin login are set. When it is off, mailbox,
 * password, alias, suspension and domain changes stay in MySQL only, exactly as before.
 */

type StalwartConfig = { url: string; username: string; password: string };

type JmapCall = [string, Record<string, unknown>, string];
type Row = Record<string, unknown> & { id: string };

export type StalwartResponse<T = unknown> = { success: boolean; data?: T; error?: string };

export type DkimRecord = { selector: string; algorithm: "rsa" | "ed25519"; host: string; value: string };

/** Raised when Stalwart refuses a change or cannot be reached. The message is safe to show an admin. */
export class StalwartError extends Error {}

const USING = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"];
const TIMEOUT_MS = 15_000;

export function getStalwartConfig(): StalwartConfig | null {
  if ((process.env.STALWART_SYNC ?? "").trim().toLowerCase() !== "on") return null;
  const url = (process.env.STALWART_API_URL || "http://127.0.0.1:18080").trim().replace(/\/+$/, "");
  const username = (process.env.STALWART_ADMIN_USERNAME ?? "").trim();
  const password = process.env.STALWART_ADMIN_PASSWORD ?? "";
  if (!url || !username || !password) return null;
  return { url, username, password };
}

export function stalwartConfigured(): boolean {
  return getStalwartConfig() !== null;
}

function requireConfig() {
  const config = getStalwartConfig();
  if (!config) throw new StalwartError("The mail server connection is not configured");
  return config;
}

function authHeader(config: StalwartConfig) {
  return `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
}

let adminAccountId: string | null = null;

/** Account id that Stalwart's management objects (x:...) live under, read from the admin's JMAP session. */
async function managementAccountId(config: StalwartConfig) {
  if (adminAccountId) return adminAccountId;
  let response: Response;
  try {
    response = await fetch(`${config.url}/jmap/session`, {
      headers: { authorization: authHeader(config) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new StalwartError("The mail server could not be reached");
  }
  if (response.status === 401) throw new StalwartError("The mail server rejected the admin login");
  if (!response.ok) throw new StalwartError(`The mail server returned ${response.status}`);
  const session = (await response.json()) as { primaryAccounts?: Record<string, string> };
  const id = session.primaryAccounts?.["urn:stalwart:jmap"];
  if (!id) throw new StalwartError("The mail server admin login has no management access");
  adminAccountId = id;
  return id;
}

/** Sends JMAP method calls and returns their responses in order. Throws on any method error. */
async function jmap(calls: (accountId: string) => JmapCall[]) {
  const config = requireConfig();
  const accountId = await managementAccountId(config);
  let response: Response;
  try {
    response = await fetch(`${config.url}/jmap/`, {
      method: "POST",
      headers: { authorization: authHeader(config), "content-type": "application/json" },
      body: JSON.stringify({ using: USING, methodCalls: calls(accountId) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new StalwartError("The mail server could not be reached");
  }
  if (response.status === 401) {
    adminAccountId = null;
    throw new StalwartError("The mail server rejected the admin login");
  }
  if (!response.ok) throw new StalwartError(`The mail server returned ${response.status}`);
  const body = (await response.json()) as { methodResponses?: [string, Record<string, unknown>, string][] };
  const results = body.methodResponses ?? [];
  for (const [name, args] of results) {
    if (name === "error") {
      const description = typeof args.description === "string" ? args.description : String(args.type ?? "unknown error");
      throw new StalwartError(`The mail server refused the request: ${description}`);
    }
  }
  return results.map(([, args]) => args);
}

/**
 * Sends JMAP calls with explicit capabilities and account ids (used for a user's mail, where the
 * admin login acts on that one user's account). Throws on any method error.
 */
export async function jmapCall(using: string[], calls: JmapCall[]) {
  const config = requireConfig();
  let response: Response;
  try {
    response = await fetch(`${config.url}/jmap/`, {
      method: "POST",
      headers: { authorization: authHeader(config), "content-type": "application/json" },
      body: JSON.stringify({ using, methodCalls: calls }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new StalwartError("The mail server could not be reached");
  }
  if (response.status === 401) throw new StalwartError("The mail server rejected the admin login");
  if (!response.ok) throw new StalwartError(`The mail server returned ${response.status}`);
  const body = (await response.json()) as { methodResponses?: [string, Record<string, unknown>, string][] };
  const results = body.methodResponses ?? [];
  for (const [name, args] of results) {
    if (name === "error") {
      const description = typeof args.description === "string" ? args.description : String(args.type ?? "unknown error");
      throw new StalwartError(`The mail server refused the request: ${description}`);
    }
  }
  return results.map(([, args]) => args);
}

/** Uploads a file into one account on the mail server (JMAP blob upload) and returns its blob id and size. */
export async function uploadBlob(accountId: string, body: Uint8Array | string, contentType: string) {
  const config = requireConfig();
  let response: Response;
  try {
    response = await fetch(`${config.url}/jmap/upload/${encodeURIComponent(accountId)}/`, {
      method: "POST",
      headers: { authorization: authHeader(config), "content-type": contentType || "application/octet-stream" },
      body: typeof body === "string" ? body : Buffer.from(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new StalwartError("The mail server could not be reached");
  }
  if (!response.ok) throw new StalwartError(`The mail server refused the upload (${response.status})`);
  const result = (await response.json()) as { blobId?: string; size?: number; type?: string };
  if (!result.blobId) throw new StalwartError("The mail server did not accept the upload");
  return { blobId: result.blobId, size: Number(result.size ?? 0), type: result.type ?? contentType };
}

/** Downloads one blob (for example a mail attachment) of an account. Returns the streamed response. */
export async function downloadBlob(accountId: string, blobId: string, name: string, type: string) {
  const config = requireConfig();
  const url = `${config.url}/jmap/download/${encodeURIComponent(accountId)}/${encodeURIComponent(blobId)}/${encodeURIComponent(name || "attachment")}?accept=${encodeURIComponent(type || "application/octet-stream")}`;
  let response: Response;
  try {
    response = await fetch(url, { headers: { authorization: authHeader(config) }, signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new StalwartError("The mail server could not be reached");
  }
  if (response.status === 404) return null;
  if (!response.ok || !response.body) throw new StalwartError(`The mail server refused the download (${response.status})`);
  return response;
}

/** Reads the outcome of a /set call and throws a readable error if Stalwart refused it. */
function setOutcome(result: Record<string, unknown>, key: string, kind: "created" | "updated" | "destroyed") {
  const refused = (kind === "created" ? result.notCreated : kind === "updated" ? result.notUpdated : result.notDestroyed) as
    | Record<string, { type?: string; description?: string; properties?: string[] }>
    | undefined;
  const problem = refused?.[key];
  if (problem) {
    const detail = [problem.description, problem.properties?.length ? `(${problem.properties.join(", ")})` : ""].filter(Boolean).join(" ");
    throw new StalwartError(`The mail server refused the change: ${detail || problem.type || "unknown reason"}`);
  }
  if (kind === "created") {
    const created = (result.created as Record<string, Row> | undefined)?.[key];
    if (!created?.id) throw new StalwartError("The mail server did not confirm the change");
    return created;
  }
  return null;
}

/** Stalwart sends and expects object lists as numbered maps: { "0": {...}, "1": {...} }. */
function toObjectList<T>(items: T[]): Record<string, T> {
  return Object.fromEntries(items.map((item, index) => [String(index), item]));
}

function fromObjectList(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  if (value && typeof value === "object") return Object.values(value as Record<string, Record<string, unknown>>);
  return [];
}

function passwordCredentials(password: string) {
  return toObjectList([{ "@type": "Password", secret: password }]);
}

function splitAddress(email: string) {
  const at = email.lastIndexOf("@");
  return { local: email.slice(0, at).toLowerCase(), domain: email.slice(at + 1).toLowerCase() };
}

/* ------------------------------------------------------------------ domains */

export async function findDomainId(name: string): Promise<string | null> {
  const domain = name.toLowerCase();
  const [, got] = await jmap((accountId) => [
    ["x:Domain/query", { accountId, filter: { name: domain } }, "q"],
    ["x:Domain/get", { accountId, "#ids": { resultOf: "q", name: "x:Domain/query", path: "/ids" }, properties: ["name"] }, "g"],
  ]);
  const match = ((got.list as Row[]) ?? []).find((row) => String(row.name).toLowerCase() === domain);
  return match ? match.id : null;
}

/** Returns the Stalwart id of the domain, creating the domain in Stalwart first if it is not there yet. */
export async function ensureDomain(name: string): Promise<string> {
  const existing = await findDomainId(name);
  if (existing) return existing;
  const [result] = await jmap((accountId) => [
    ["x:Domain/set", { accountId, create: { d1: { name: name.toLowerCase(), enable: true } } }, "s"],
  ]);
  return setOutcome(result, "d1", "created")!.id;
}

/** The DKIM keys Stalwart signs this domain's mail with, as DNS TXT records. */
export async function domainDkimRecords(domainName: string): Promise<DkimRecord[]> {
  const domainId = await findDomainId(domainName);
  if (!domainId) return [];
  const [got] = await jmap((accountId) => [
    ["x:DkimSignature/get", { accountId, ids: null, properties: ["@type", "domainId", "selector", "stage", "publicKey"] }, "g"],
  ]);
  return ((got.list as Row[]) ?? [])
    .filter((row) => row.domainId === domainId && row.stage === "active" && typeof row.publicKey === "string")
    .map((row) => {
      const algorithm = String(row["@type"] ?? "").toLowerCase().includes("ed25519") ? "ed25519" : "rsa";
      return {
        selector: String(row.selector),
        algorithm,
        host: `${row.selector}._domainkey.${domainName.toLowerCase()}`,
        value: `v=DKIM1; k=${algorithm}; p=${row.publicKey}`,
      } satisfies DkimRecord;
    })
    .sort((a, b) => (a.algorithm === b.algorithm ? a.selector.localeCompare(b.selector) : a.algorithm === "rsa" ? -1 : 1));
}

/* ----------------------------------------------------------------- accounts */

type AccountRow = Row & { name?: string; domainId?: string; emailAddress?: string; aliases?: unknown };

export async function findAccount(email: string): Promise<AccountRow | null> {
  const { local, domain } = splitAddress(email);
  const domainId = await findDomainId(domain);
  if (!domainId) return null;
  const [, got] = await jmap((accountId) => [
    ["x:Account/query", { accountId, filter: { "@type": "User", name: local, domainId } }, "q"],
    [
      "x:Account/get",
      {
        accountId,
        "#ids": { resultOf: "q", name: "x:Account/query", path: "/ids" },
        properties: ["name", "domainId", "emailAddress", "aliases"],
      },
      "g",
    ],
  ]);
  const match = ((got.list as AccountRow[]) ?? []).find(
    (row) => String(row.emailAddress ?? "").toLowerCase() === email.toLowerCase() || (row.name === local && row.domainId === domainId),
  );
  return match ?? null;
}

async function requireAccount(email: string) {
  const account = await findAccount(email);
  if (!account) throw new StalwartError(`The mailbox ${email} does not exist on the mail server`);
  return account;
}

async function updateAccount(id: string, patch: Record<string, unknown>) {
  const [result] = await jmap((accountId) => [["x:Account/set", { accountId, update: { [id]: patch } }, "s"]]);
  setOutcome(result, id, "updated");
}

/** Creates a mailbox account in Stalwart. The domain is added to Stalwart first if needed. */
export async function createAccount(input: { email: string; password: string; quotaBytes?: number | null; description?: string }) {
  const { local, domain } = splitAddress(input.email);
  const domainId = await ensureDomain(domain);
  const account: Record<string, unknown> = {
    "@type": "User",
    name: local,
    domainId,
    credentials: passwordCredentials(input.password),
    roles: { "@type": "User" },
  };
  if (input.description) account.description = input.description;
  if (input.quotaBytes && input.quotaBytes > 0) account.quotas = { maxDiskQuota: Math.floor(input.quotaBytes) };
  const [result] = await jmap((accountId) => [["x:Account/set", { accountId, create: { a1: account } }, "s"]]);
  return setOutcome(result, "a1", "created")!.id;
}

/** Sets the mailbox password in Stalwart. Creates the account if it is missing (links older mailboxes). */
export async function setAccountPassword(email: string, password: string, options: { quotaBytes?: number | null } = {}) {
  const account = await findAccount(email);
  if (!account) {
    await createAccount({ email, password, quotaBytes: options.quotaBytes });
    return "created" as const;
  }
  // Change only the password entry, so anything else on the account (for example app passwords) is kept.
  const [got] = await jmap((accountId) => [["x:Account/get", { accountId, ids: [account.id], properties: ["credentials"] }, "g"]]);
  const credentials = ((got.list as Row[]) ?? [])[0]?.credentials as Record<string, { "@type"?: string }> | undefined;
  const passwordKey = Object.entries(credentials ?? {}).find(([, credential]) => credential["@type"] === "Password")?.[0];
  await updateAccount(account.id, passwordKey ? { [`credentials/${passwordKey}/secret`]: password } : { credentials: passwordCredentials(password) });
  return "updated" as const;
}

/** Suspended: no sign-in and no sending. Mail keeps arriving so nothing is lost. */
export async function setAccountSuspended(email: string, suspended: boolean) {
  const account = await findAccount(email);
  if (!account) return "missing" as const;
  await updateAccount(account.id, {
    // Sets are sent as { value: true } maps.
    permissions: suspended
      ? { "@type": "Merge", enabledPermissions: {}, disabledPermissions: { authenticate: true, emailSend: true } }
      : { "@type": "Inherit" },
  });
  return "updated" as const;
}

export async function setAccountQuota(email: string, quotaBytes: number) {
  const account = await requireAccount(email);
  await updateAccount(account.id, { quotas: { maxDiskQuota: Math.floor(quotaBytes) } });
}

/** Deletes the Stalwart account and its mail. Returns "missing" when it was not on the mail server. */
export async function deleteAccount(email: string) {
  const account = await findAccount(email);
  if (!account) return "missing" as const;
  const [result] = await jmap((accountId) => [["x:Account/set", { accountId, destroy: [account.id] }, "s"]]);
  setOutcome(result, account.id, "destroyed");
  return "deleted" as const;
}

function aliasList(account: AccountRow) {
  return fromObjectList(account.aliases).map((alias) => ({
    name: String(alias.name ?? ""),
    domainId: String(alias.domainId ?? ""),
    enable: alias.enable !== false,
    ...(alias.description ? { description: alias.description } : {}),
  }));
}

export async function addAccountAlias(mailboxEmail: string, aliasEmail: string) {
  const account = await requireAccount(mailboxEmail);
  const { local, domain } = splitAddress(aliasEmail);
  const domainId = await ensureDomain(domain);
  const aliases = aliasList(account);
  if (aliases.some((alias) => alias.name === local && alias.domainId === domainId)) return;
  await updateAccount(account.id, { aliases: toObjectList([...aliases, { name: local, domainId, enable: true }]) });
}

export async function removeAccountAlias(mailboxEmail: string, aliasEmail: string) {
  const account = await findAccount(mailboxEmail);
  if (!account) return "missing" as const;
  const { local, domain } = splitAddress(aliasEmail);
  const domainId = await findDomainId(domain);
  const aliases = aliasList(account);
  const kept = aliases.filter((alias) => !(alias.name === local && alias.domainId === domainId));
  if (kept.length !== aliases.length) await updateAccount(account.id, { aliases: toObjectList(kept) });
  return "updated" as const;
}

/** Sets the display name (description) of the mailbox account. */
export async function setAccountDescription(email: string, description: string) {
  const account = await findAccount(email);
  if (!account) return "missing" as const;
  await updateAccount(account.id, { description: description || null });
  return "updated" as const;
}

/**
 * Removes a domain from Stalwart, but only when no mail account uses it there.
 * Returns "kept" when accounts remain (for example ones created outside SurfSync), "missing" when absent.
 */
export async function deleteDomainIfUnused(name: string) {
  const domainId = await findDomainId(name);
  if (!domainId) return "missing" as const;
  const [query] = await jmap((accountId) => [["x:Account/query", { accountId, filter: { domainId } }, "q"]]);
  if (((query.ids as string[]) ?? []).length > 0) return "kept" as const;
  const [signatures] = await jmap((accountId) => [["x:DkimSignature/get", { accountId, ids: null, properties: ["domainId"] }, "g"]]);
  const ids = ((signatures.list as Row[]) ?? []).filter((row) => row.domainId === domainId).map((row) => row.id);
  if (ids.length) {
    const [result] = await jmap((accountId) => [["x:DkimSignature/set", { accountId, destroy: ids }, "s"]]);
    for (const id of ids) setOutcome(result, id, "destroyed");
  }
  const [result] = await jmap((accountId) => [["x:Domain/set", { accountId, destroy: [domainId] }, "s"]]);
  setOutcome(result, domainId, "destroyed");
  return "deleted" as const;
}

/* --------------------------------------------------------------- diagnostics */

/** Used by POST /api/admin/stalwart/test. */
export async function testStalwartConnection(): Promise<StalwartResponse<{ status: string; domains: string[] }>> {
  try {
    const [got] = await jmap((accountId) => [["x:Domain/get", { accountId, ids: null, properties: ["name"] }, "g"]]);
    const domains = ((got.list as Row[]) ?? []).map((row) => String(row.name));
    return { success: true, data: { status: "connected", domains } };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Unknown Stalwart error" };
  }
}
