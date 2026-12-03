import { randomBytes } from "crypto";
import type { RowDataPacket } from "mysql2";
import { getPool } from "@/lib/db";
import { GST_PERCENT, monthlyTotalPaise, plans as sitePlans, type Plan } from "@/lib/plans";
import { addColumnIfMissing } from "@/lib/schema-helpers";

type PlanRow = RowDataPacket & {
  id: string;
  name: string;
  monthly_price: string | number;
  annual_price: string | number;
  currency: string;
  mailbox_limit: number;
  storage_gb: number;
  features: string | string[];
  status: "active" | "inactive";
  suits: string;
  was_monthly_inr: number;
  off_percent: number;
  featured: number;
  sort_order?: number;
};

let ready: Promise<void> | null = null;

/** Plan ids are generated as plan_<hex>; the four built-in plans use short words. */
const PLAN_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** Plans the public website shows and checkout sells: active, priced in INR. */
const PUBLIC_PLANS_SQL =
  "SELECT * FROM plans WHERE status = 'active' AND currency = 'INR' ORDER BY sort_order ASC, monthly_price ASC, name ASC";

function money(value: string | number) {
  return Number(value);
}

function featuresOf(value: string | string[]) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function present(row: PlanRow, includeStatus: boolean) {
  const monthlyPrice = money(row.monthly_price);
  const plan: Record<string, unknown> = {
    planId: row.id,
    name: row.name,
    monthlyPrice,
    annualPrice: money(row.annual_price),
    currency: row.currency,
    mailboxLimit: row.mailbox_limit,
    storageGb: row.storage_gb,
    features: featuresOf(row.features),
    suits: row.suits,
    wasMonthlyInr: row.was_monthly_inr,
    offPercent: row.off_percent,
    featured: Boolean(row.featured),
    sortOrder: Number(row.sort_order ?? 0),
    gstPercent: GST_PERCENT,
    monthlyTotalPaise: monthlyTotalPaise(toSitePlan(row)),
  };
  if (includeStatus) plan.status = row.status;
  return plan;
}

/** Converts a database row into the shape the website and checkout use. */
function toSitePlan(row: PlanRow): Plan {
  return {
    id: row.id,
    name: row.name,
    suits: row.suits ?? "",
    priceMonthlyInr: money(row.monthly_price),
    wasMonthlyInr: Number(row.was_monthly_inr ?? 0),
    offPercent: Number(row.off_percent ?? 0),
    renewsMonthlyInr: 0,
    extraMonths: 0,
    mailboxes: Number(row.mailbox_limit),
    storagePerMailboxGb: Number(row.storage_gb),
    notes: featuresOf(row.features),
    featured: Boolean(row.featured),
  };
}

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parseAmount(value: unknown) {
  const amount = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) return null;
  const paise = Math.round(amount * 100);
  if (Math.abs(amount * 100 - paise) > 1e-6) return null;
  return paise / 100;
}

function parseLimit(value: unknown) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0 || number > 100000) return null;
  return number;
}

/** Whole number in a range; returns null when invalid. */
function parseInteger(value: unknown, min: number, max: number) {
  const number = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) return null;
  return number;
}

function parseBoolean(value: unknown) {
  if (value === true || value === 1 || value === "true" || value === "1") return true;
  if (value === false || value === 0 || value === "false" || value === "0") return false;
  return null;
}

function parseFeatures(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) return null;
  const features: string[] = [];
  for (const item of value) {
    const text = clean(item, 80);
    if (!text) return null;
    features.push(text);
  }
  return features;
}

async function ensurePlans() {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS plans (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      monthly_price DECIMAL(12,2) NOT NULL,
      annual_price DECIMAL(12,2) NOT NULL,
      currency CHAR(3) NOT NULL,
      mailbox_limit INT NOT NULL,
      storage_gb INT NOT NULL,
      features JSON NOT NULL,
      status ENUM('active','inactive') NOT NULL,
      suits VARCHAR(200) NOT NULL,
      was_monthly_inr INT NOT NULL,
      off_percent INT NOT NULL,
      featured TINYINT(1) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY plans_name (name)
    )
  `);
  // Display order on the public website (lower first). Added later, so existing tables get it here.
  await addColumnIfMissing("plans", "sort_order", "INT NOT NULL DEFAULT 0");
  const [rows] = await pool.query<RowDataPacket[]>("SELECT id FROM plans LIMIT 1");
  if (rows.length > 0) return;
  const now = new Date();
  for (const plan of sitePlans) {
    await pool.query(
      `INSERT INTO plans
        (id, name, monthly_price, annual_price, currency, mailbox_limit, storage_gb, features, status, suits, was_monthly_inr, off_percent, featured, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'INR', ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
      [
        plan.id,
        plan.name,
        plan.priceMonthlyInr,
        plan.priceMonthlyInr * 12,
        plan.mailboxes,
        plan.storagePerMailboxGb,
        JSON.stringify(plan.notes),
        plan.suits,
        plan.wasMonthlyInr,
        plan.offPercent,
        plan.featured ? 1 : 0,
        now,
        now,
      ],
    );
  }
}

export function prepareCatalog() {
  if (!ready) {
    ready = ensurePlans().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

/** Plans for the public website, in display order. Reads the database directly (no cache). */
export async function readPublicPlans(): Promise<Plan[]> {
  await prepareCatalog();
  const [rows] = await getPool().query<PlanRow[]>(PUBLIC_PLANS_SQL);
  return rows.map(toSitePlan);
}

/**
 * One plan that can be bought right now (active, INR), read fresh from the database.
 * Checkout uses this so the price always comes from the server, never from the browser.
 */
export async function findPublicPlan(id: string): Promise<Plan | null> {
  if (!PLAN_ID.test(id)) return null;
  await prepareCatalog();
  const [rows] = await getPool().query<PlanRow[]>(
    "SELECT * FROM plans WHERE id = ? AND status = 'active' AND currency = 'INR' LIMIT 1",
    [id],
  );
  return rows[0] ? toSitePlan(rows[0]) : null;
}

/** Mailbox and storage limits of a plan, active or not (used when an older order has no copy of them). */
export async function findPlanLimits(id: string): Promise<{ mailboxes: number; storagePerMailboxGb: number } | null> {
  if (!PLAN_ID.test(id)) return null;
  await prepareCatalog();
  const [rows] = await getPool().query<PlanRow[]>("SELECT * FROM plans WHERE id = ? LIMIT 1", [id]);
  return rows[0] ? { mailboxes: Number(rows[0].mailbox_limit), storagePerMailboxGb: Number(rows[0].storage_gb) } : null;
}

export async function listActivePlans() {
  await prepareCatalog();
  const [rows] = await getPool().query<PlanRow[]>(
    "SELECT * FROM plans WHERE status = 'active' ORDER BY sort_order ASC, monthly_price ASC, name ASC",
  );
  const plans = rows.map((row) => present(row, false));
  return { success: true, count: plans.length, plans };
}

function fieldsFrom(body: Record<string, unknown>, existing?: PlanRow) {
  const name = clean(body.name, 120) || (existing ? existing.name : "");
  const currency = (clean(body.currency, 3) || (existing ? existing.currency : "INR")).toUpperCase();
  const monthlyPrice = body.monthlyPrice === undefined && existing ? money(existing.monthly_price) : parseAmount(body.monthlyPrice);
  const annualPrice = body.annualPrice === undefined && existing ? money(existing.annual_price) : parseAmount(body.annualPrice);
  const mailboxLimit = body.mailboxLimit === undefined && existing ? existing.mailbox_limit : parseLimit(body.mailboxLimit);
  const storageGb = body.storageGb === undefined && existing ? existing.storage_gb : parseLimit(body.storageGb);
  const features = body.features === undefined && existing ? featuresOf(existing.features) : parseFeatures(body.features);
  if (!name) return { error: "name is required" };
  if (!/^[A-Z]{3}$/.test(currency)) return { error: "currency must be a 3-letter code" };
  if (monthlyPrice === null || annualPrice === null) return { error: "monthlyPrice and annualPrice must be positive numbers" };
  if (mailboxLimit === null || storageGb === null) return { error: "mailboxLimit and storageGb must be positive whole numbers" };
  if (features === null) return { error: "features must be a list of short text items" };

  // Website display fields (optional). Leaving one out keeps the current value, or a neutral default on create.
  const suits = body.suits === undefined ? (existing ? existing.suits : "") : clean(body.suits, 200);
  const wasMonthlyInr =
    body.wasMonthlyInr === undefined ? (existing ? Number(existing.was_monthly_inr) : 0) : parseInteger(body.wasMonthlyInr, 0, 10_000_000);
  const offPercent = body.offPercent === undefined ? (existing ? Number(existing.off_percent) : 0) : parseInteger(body.offPercent, 0, 99);
  const featured = body.featured === undefined ? (existing ? Boolean(existing.featured) : false) : parseBoolean(body.featured);
  const sortOrder = body.sortOrder === undefined ? (existing ? Number(existing.sort_order ?? 0) : 0) : parseInteger(body.sortOrder, -10000, 10000);
  if (body.suits !== undefined && typeof body.suits !== "string") return { error: "suits must be text" };
  if (wasMonthlyInr === null) return { error: "wasMonthlyInr must be a whole number of rupees (0 for none)" };
  if (offPercent === null) return { error: "offPercent must be a whole number from 0 to 99" };
  if (featured === null) return { error: "featured must be true or false" };
  if (sortOrder === null) return { error: "sortOrder must be a whole number" };
  return { name, currency, monthlyPrice, annualPrice, mailboxLimit, storageGb, features, suits, wasMonthlyInr, offPercent, featured, sortOrder };
}

async function nameTaken(name: string, exceptId?: string) {
  const [rows] = await getPool().query<RowDataPacket[]>(
    "SELECT id FROM plans WHERE LOWER(name) = LOWER(?) AND id <> ? LIMIT 1",
    [name, exceptId ?? ""],
  );
  return rows.length > 0;
}

function deskPriceLocked(planId: string, monthlyPrice: number) {
  const site = sitePlans.find((plan) => plan.id === planId) as Plan | undefined;
  return Boolean(site && planId === "desk" && monthlyPrice !== site.priceMonthlyInr);
}

export async function changePlan(body: Record<string, unknown>) {
  await prepareCatalog();
  const pool = getPool();
  const action = clean(body.action, 20).toLowerCase();
  if (action === "create") {
    const fields = fieldsFrom(body);
    if ("error" in fields) return { status: 400, body: { success: false, message: fields.error } };
    if (await nameTaken(fields.name)) return { status: 409, body: { success: false, message: "A plan with this name already exists" } };
    const now = new Date();
    const id = `plan_${randomBytes(8).toString("hex")}`;
    await pool.query(
      `INSERT INTO plans
        (id, name, monthly_price, annual_price, currency, mailbox_limit, storage_gb, features, status, suits, was_monthly_inr, off_percent, featured, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        fields.name,
        fields.monthlyPrice,
        fields.annualPrice,
        fields.currency,
        fields.mailboxLimit,
        fields.storageGb,
        JSON.stringify(fields.features),
        fields.suits,
        fields.wasMonthlyInr,
        fields.offPercent,
        fields.featured ? 1 : 0,
        fields.sortOrder,
        now,
        now,
      ],
    );
    const [rows] = await pool.query<PlanRow[]>("SELECT * FROM plans WHERE id = ? LIMIT 1", [id]);
    return { status: 201, body: { success: true, message: "Plan created", plan: present(rows[0], true) } };
  }

  const planId = clean(body.planId, 80);
  const [found] = await pool.query<PlanRow[]>("SELECT * FROM plans WHERE id = ? LIMIT 1", [planId]);
  const plan = found[0];
  if (!plan) return { status: 404, body: { success: false, message: "Plan not found" } };

  if (action === "deactivate") {
    await pool.query("UPDATE plans SET status = 'inactive', updated_at = ? WHERE id = ?", [new Date(), plan.id]);
    plan.status = "inactive";
    return { status: 200, body: { success: true, message: "Plan deactivated", plan: present(plan, true) } };
  }

  if (action === "activate") {
    await pool.query("UPDATE plans SET status = 'active', updated_at = ? WHERE id = ?", [new Date(), plan.id]);
    plan.status = "active";
    return { status: 200, body: { success: true, message: "Plan activated", plan: present(plan, true) } };
  }

  if (action === "update") {
    const fields = fieldsFrom(body, plan);
    if ("error" in fields) return { status: 400, body: { success: false, message: fields.error } };
    if (deskPriceLocked(plan.id, fields.monthlyPrice)) {
      return { status: 400, body: { success: false, message: "Desk stays at the current test price until the final step" } };
    }
    if (await nameTaken(fields.name, plan.id)) return { status: 409, body: { success: false, message: "A plan with this name already exists" } };
    await pool.query(
      `UPDATE plans
       SET name = ?, monthly_price = ?, annual_price = ?, currency = ?, mailbox_limit = ?, storage_gb = ?, features = ?,
           suits = ?, was_monthly_inr = ?, off_percent = ?, featured = ?, sort_order = ?, updated_at = ?
       WHERE id = ?`,
      [
        fields.name,
        fields.monthlyPrice,
        fields.annualPrice,
        fields.currency,
        fields.mailboxLimit,
        fields.storageGb,
        JSON.stringify(fields.features),
        fields.suits,
        fields.wasMonthlyInr,
        fields.offPercent,
        fields.featured ? 1 : 0,
        fields.sortOrder,
        new Date(),
        plan.id,
      ],
    );
    const [rows] = await pool.query<PlanRow[]>("SELECT * FROM plans WHERE id = ? LIMIT 1", [plan.id]);
    return { status: 200, body: { success: true, message: "Plan updated", plan: present(rows[0], true) } };
  }

  return { status: 400, body: { success: false, message: "action must be create, update, deactivate, or activate" } };
}
