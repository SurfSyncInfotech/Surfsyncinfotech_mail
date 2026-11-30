import type { RowDataPacket } from "mysql2";
import { audit } from "@/lib/audit";
import { getPool, mysqlConfigured } from "@/lib/db";
import { fail, iso, newId, paging, readJson, text, validEmail, validPhone } from "@/lib/http";
import { once } from "@/lib/schema-helpers";
import { requireSession } from "@/lib/session";
import { ENQUIRY_TYPES } from "@/lib/support-types";

type Row = RowDataPacket & Record<string, unknown>;

const STATUSES = ["new", "in_progress", "resolved", "spam"] as const;
type EnquiryStatus = (typeof STATUSES)[number];

const prepareSupport = once(async () => {
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS support_enquiries (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      full_name VARCHAR(120) NOT NULL,
      email VARCHAR(160) NOT NULL,
      company_name VARCHAR(160) NULL,
      phone VARCHAR(20) NULL,
      enquiry_type VARCHAR(20) NOT NULL,
      subject VARCHAR(200) NOT NULL,
      message TEXT NOT NULL,
      status ENUM('new','in_progress','resolved','spam') NOT NULL DEFAULT 'new',
      ip_address VARCHAR(45) NULL,
      user_agent VARCHAR(500) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY support_status (status, created_at),
      KEY support_email (email, created_at)
    )
  `);
});

// Per-process limit on top of the database check below: 5 enquiries per IP per 10 minutes.
const hits = new Map<string, number[]>();
const WINDOW_MS = 10 * 60 * 1000;

function clientIp(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || request.headers.get("x-real-ip") || "local").slice(0, 45);
}

function limited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= 5) return true;
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

/** POST /api/support (public). Body: fullName, email, companyName?, phone?, enquiryType, subject, message, website (must stay empty). */
export async function submitEnquiry(request: Request) {
  if (!mysqlConfigured()) return fail(503, "Support is not configured.");
  const parsed = await readJson(request, 30_000);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;

  // Hidden "website" field: people never fill it, simple bots do. Answer as if it worked and store nothing.
  if (text(body.website, 200)) return Response.json({ success: true, message: "Thank you. We have your message." }, { status: 201 });

  const fullName = text(body.fullName, 120).replace(/\s+/g, " ");
  const email = text(body.email, 160).toLowerCase();
  const companyName = text(body.companyName, 160).replace(/\s+/g, " ");
  const phone = text(body.phone, 20);
  const enquiryType = text(body.enquiryType, 20);
  const subject = text(body.subject, 200).replace(/\s+/g, " ");
  const message = typeof body.message === "string" ? body.message.trim() : "";

  const errors: Record<string, string> = {};
  if (fullName.length < 2) errors.fullName = "Enter your full name.";
  if (!validEmail(email)) errors.email = "Enter an email address we can reply to.";
  if (phone && !validPhone(phone)) errors.phone = "Enter a valid phone number, or leave it empty.";
  if (!ENQUIRY_TYPES.some((type) => type.value === enquiryType)) errors.enquiryType = "Choose an enquiry type.";
  if (subject.length < 3) errors.subject = "Add a short subject.";
  if (message.length < 10) errors.message = "Tell us a little more (at least 10 characters).";
  if (message.length > 5000) errors.message = "Keep the message under 5000 characters.";
  if (Object.keys(errors).length > 0) return fail(400, "Please check the highlighted fields.", { errors });

  const ip = clientIp(request);
  if (limited(ip)) return fail(429, "Too many messages from this connection. Please try again in a few minutes.");

  await prepareSupport();
  const pool = getPool();
  const [recent] = await pool.query<Row[]>(
    "SELECT COUNT(*) AS n FROM support_enquiries WHERE email = ? AND created_at > ?",
    [email, new Date(Date.now() - 60 * 60 * 1000)],
  );
  if (Number(recent[0]?.n ?? 0) >= 5) return fail(429, "We already have several messages from this address. We will reply soon.");

  const now = new Date();
  const id = newId("enq");
  await pool.query(
    `INSERT INTO support_enquiries
      (id, full_name, email, company_name, phone, enquiry_type, subject, message, status, ip_address, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`,
    [id, fullName, email, companyName || null, phone || null, enquiryType, subject, message, ip, request.headers.get("user-agent")?.slice(0, 500) ?? null, now, now],
  );
  return Response.json({ success: true, message: "Thank you. We have your message.", reference: id }, { status: 201 });
}

function presentEnquiry(row: Row) {
  return {
    enquiryId: row.id,
    fullName: row.full_name,
    email: row.email,
    companyName: row.company_name ?? null,
    phone: row.phone ?? null,
    enquiryType: row.enquiry_type,
    enquiryTypeLabel: ENQUIRY_TYPES.find((type) => type.value === row.enquiry_type)?.label ?? row.enquiry_type,
    subject: row.subject,
    message: row.message,
    status: row.status,
    ipAddress: row.ip_address ?? null,
    createdAt: iso(row.created_at as Date),
    updatedAt: iso(row.updated_at as Date),
  };
}

/** GET /api/admin/support?status=&type=&q= (super admin) */
export async function listEnquiries(request: Request) {
  const session = await requireSession(request, ["super_admin"]);
  if ("error" in session) return session.error;
  await prepareSupport();
  const { limit, offset, params } = paging(request);
  const where: string[] = [];
  const values: unknown[] = [];
  const status = params.get("status");
  const type = params.get("type");
  const q = text(params.get("q"), 160);
  if (status && STATUSES.includes(status as EnquiryStatus)) {
    where.push("status = ?");
    values.push(status);
  }
  if (type && ENQUIRY_TYPES.some((item) => item.value === type)) {
    where.push("enquiry_type = ?");
    values.push(type);
  }
  if (q) {
    where.push("(full_name LIKE ? OR email LIKE ? OR company_name LIKE ? OR subject LIKE ?)");
    values.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pool = getPool();
  const [count] = await pool.query<Row[]>(`SELECT COUNT(*) AS n FROM support_enquiries ${clause}`, values);
  const [rows] = await pool.query<Row[]>(`SELECT * FROM support_enquiries ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...values, limit, offset]);
  const [byStatus] = await pool.query<Row[]>("SELECT status, COUNT(*) AS n FROM support_enquiries GROUP BY status");
  return Response.json({
    success: true,
    counts: Object.fromEntries(STATUSES.map((item) => [item, Number(byStatus.find((row) => row.status === item)?.n ?? 0)])),
    total: Number(count[0]?.n ?? 0),
    limit,
    offset,
    enquiries: rows.map(presentEnquiry),
  });
}

/** PUT /api/admin/support/{id} body: { "status": "new|in_progress|resolved|spam" } (super admin) */
export async function updateEnquiry(request: Request, id: string) {
  const session = await requireSession(request, ["super_admin"]);
  if ("error" in session) return session.error;
  const parsed = await readJson(request, 5_000);
  if ("error" in parsed) return parsed.error;
  const status = text(parsed.body.status, 20) as EnquiryStatus;
  if (!STATUSES.includes(status)) return fail(400, `status must be one of: ${STATUSES.join(", ")}`);
  await prepareSupport();
  const pool = getPool();
  const [rows] = await pool.query<Row[]>("SELECT * FROM support_enquiries WHERE id = ? LIMIT 1", [id.slice(0, 40)]);
  const enquiry = rows[0];
  if (!enquiry) return fail(404, "Enquiry not found");
  await pool.query("UPDATE support_enquiries SET status = ?, updated_at = ? WHERE id = ?", [status, new Date(), enquiry.id]);
  await audit(request, {
    userId: session.user.id,
    companyId: null,
    action: "support.status",
    entityType: "support_enquiry",
    entityId: String(enquiry.id),
    oldValues: { status: enquiry.status },
    newValues: { status },
  });
  const [updated] = await pool.query<Row[]>("SELECT * FROM support_enquiries WHERE id = ? LIMIT 1", [enquiry.id]);
  return Response.json({ success: true, message: "Enquiry updated", enquiry: presentEnquiry(updated[0]) });
}
