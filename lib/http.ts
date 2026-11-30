import { randomBytes } from "crypto";
import { unstable_rethrow } from "next/navigation";

export type JsonBody = Record<string, unknown>;

export function fail(status: number, message: string, extra: Record<string, unknown> = {}) {
  return Response.json({ success: false, message, ...extra }, { status });
}

export async function readJson(request: Request, max = 100_000): Promise<{ body: JsonBody } | { error: Response }> {
  const raw = await request.text();
  if (raw.length > max) return { error: fail(413, "Request body is too large") };
  if (!raw.trim().length) return { body: {} };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: fail(400, "Request body must be a JSON object") };
    }
    return { body: parsed as JsonBody };
  } catch {
    return { error: fail(400, "Request body must be JSON") };
  }
}

export async function handle(label: string, run: () => Promise<Response>) {
  try {
    return await run();
  } catch (error) {
    // Let Next.js internal signals (for example "this route is dynamic" during the build) pass through.
    unstable_rethrow(error);
    console.error(`${label} service error:`, error);
    return fail(500, `${label} service error`);
  }
}

export function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function validEmail(value: string) {
  return value.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function validPhone(value: string) {
  return /^\+?[0-9][0-9 -]{6,18}[0-9]$/.test(value);
}

export function newId(prefix: string) {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

export function iso(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function day(value: Date | string | null | undefined) {
  if (!value) return null;
  if (value instanceof Date) {
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const date = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${date}`;
  }
  return String(value).slice(0, 10);
}

export function paging(request: Request, defaultLimit = 50, maxLimit = 200) {
  const params = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Number.parseInt(params.get("limit") ?? "", 10) || defaultLimit, 1), maxLimit);
  const offset = Math.max(Number.parseInt(params.get("offset") ?? "", 10) || 0, 0);
  return { limit, offset, params };
}

export function parseJsonColumn<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
