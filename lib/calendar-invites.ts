/**
 * Calendar invitations: an email from the organizer's own mailbox with a standard .ics file
 * (METHOD:REQUEST for new/changed events, METHOD:CANCEL for removed attendees or deleted events),
 * so Gmail, Outlook and phones can add the event to the attendee's calendar.
 * Sent only when the mail server is connected; the event itself is always saved first.
 */
import { validEmail } from "@/lib/http";
import { stalwartConfigured } from "@/lib/stalwart";
import { sendMessage, uploadAttachment } from "@/lib/stalwart-mail";

export const MAX_ATTENDEES = 50;
const TIMEZONE = "Asia/Kolkata";

export type InviteEvent = {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: Date;
  endAt: Date;
  allDay: boolean;
  sequence: number;
};

export type InviteResult = {
  status: "none" | "sent" | "skipped" | "failed";
  invited: string[];
  cancelled: string[];
  message?: string;
};

/** Attendee emails from a list (strings or { email }) or a comma-separated string. Returns null if any is invalid. */
export function parseAttendees(value: unknown, organizerEmail: string): string[] | null {
  if (value === undefined || value === null || value === "") return [];
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;]/) : null;
  if (!raw) return null;
  const organizer = organizerEmail.toLowerCase();
  const list: string[] = [];
  for (const item of raw) {
    const email = (typeof item === "string" ? item : item && typeof item === "object" ? String((item as { email?: unknown }).email ?? "") : "").trim().toLowerCase();
    if (!email) continue;
    if (!validEmail(email)) return null;
    if (email !== organizer && !list.includes(email)) list.push(email);
  }
  return list.length > MAX_ATTENDEES ? null : list;
}

export function attendeesOf(value: unknown): string[] {
  if (!value) return [];
  try {
    const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ .ics */

function escapeText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Folds a content line at 75 octets (RFC 5545), never splitting a UTF-8 character. */
function fold(line: string) {
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

const utc = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dateOnly = (date: Date) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  return parts.replace(/-/g, "");
};

export function buildIcs(event: InviteEvent, organizer: { email: string; name: string }, attendees: string[], method: "REQUEST" | "CANCEL") {
  const lines = [
    "BEGIN:VCALENDAR",
    "PRODID:-//SurfSync Mail//Calendar//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${method}`,
    "BEGIN:VEVENT",
    `UID:${event.id}@surfsyncinfotech.in`,
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${utc(new Date())}`,
  ];
  if (event.allDay) {
    const end = new Date(event.endAt.getTime());
    const startDay = dateOnly(event.startAt);
    let endDay = dateOnly(end);
    if (endDay <= startDay) endDay = dateOnly(new Date(event.startAt.getTime() + 24 * 60 * 60 * 1000));
    lines.push(`DTSTART;VALUE=DATE:${startDay}`, `DTEND;VALUE=DATE:${endDay}`);
  } else {
    lines.push(`DTSTART:${utc(event.startAt)}`, `DTEND:${utc(event.endAt)}`);
  }
  lines.push(`SUMMARY:${escapeText(event.title)}`);
  if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  lines.push(`ORGANIZER;CN=${escapeText(organizer.name || organizer.email).replace(/:/g, " ")}:mailto:${organizer.email}`);
  for (const email of attendees) lines.push(`ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${email}`);
  lines.push(`STATUS:${method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`, "TRANSP:OPAQUE", "END:VEVENT", "END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/* ---------------------------------------------------------------- email */

function when(event: InviteEvent) {
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: TIMEZONE, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: TIMEZONE, hour: "numeric", minute: "2-digit" });
  if (event.allDay) return `${day.format(event.startAt)} (all day)`;
  const sameDay = day.format(event.startAt) === day.format(event.endAt);
  return sameDay
    ? `${day.format(event.startAt)}, ${time.format(event.startAt)} – ${time.format(event.endAt)} (IST)`
    : `${day.format(event.startAt)}, ${time.format(event.startAt)} – ${day.format(event.endAt)}, ${time.format(event.endAt)} (IST)`;
}

async function sendOne(organizer: { email: string; name: string }, event: InviteEvent, to: string[], everyone: string[], kind: "new" | "updated" | "cancelled") {
  const method = kind === "cancelled" ? "CANCEL" : "REQUEST";
  const ics = buildIcs(event, organizer, everyone, method);
  const file = await uploadAttachment(organizer.email, new TextEncoder().encode(ics), `text/calendar; method=${method}; charset=utf-8`);
  const heading = kind === "new" ? "Invitation" : kind === "updated" ? "Updated invitation" : "Cancelled";
  const intro =
    kind === "new"
      ? `${organizer.name || organizer.email} has invited you to an event.`
      : kind === "updated"
        ? `${organizer.name || organizer.email} has updated this event.`
        : `${organizer.name || organizer.email} has cancelled this event.`;
  const text = [
    intro,
    "",
    `Event: ${event.title}`,
    `When: ${when(event)}`,
    ...(event.location ? [`Where: ${event.location}`] : []),
    `Organizer: ${organizer.name ? `${organizer.name} <${organizer.email}>` : organizer.email}`,
    ...(event.description ? ["", event.description] : []),
    "",
    kind === "cancelled" ? "Open the attached file to remove it from your calendar." : "Open the attached invite.ics to add it to your calendar. Reply to this email to answer the organizer.",
  ].join("\n");
  const sent = await sendMessage(organizer.email, {
    to,
    cc: [],
    bcc: [],
    subject: `${heading}: ${event.title} @ ${when(event)}`,
    text,
    name: organizer.name || undefined,
    attachments: [{ attachmentId: file.attachmentId, name: kind === "cancelled" ? "cancel.ics" : "invite.ics", type: `text/calendar; method=${method}` }],
  });
  if (!sent) throw new Error("The mail server did not send the invitation");
}

/**
 * Sends invitations and cancellations. Never throws: the event is already saved, so a mail problem is reported
 * in the result (status "failed" with a message) instead of failing the whole request.
 */
export async function notifyAttendees(
  organizer: { email: string; name: string },
  event: InviteEvent,
  plan: { invite: string[]; inviteKind: "new" | "updated"; cancel: string[]; everyone: string[] },
): Promise<InviteResult> {
  if (!plan.invite.length && !plan.cancel.length) return { status: "none", invited: [], cancelled: [] };
  if (!stalwartConfigured()) {
    return { status: "skipped", invited: [], cancelled: [], message: "Invitations need the mail server, which is not connected here" };
  }
  try {
    if (plan.invite.length) await sendOne(organizer, event, plan.invite, plan.everyone, plan.inviteKind);
    if (plan.cancel.length) await sendOne(organizer, event, plan.cancel, plan.cancel, "cancelled");
    return { status: "sent", invited: plan.invite, cancelled: plan.cancel };
  } catch (error) {
    console.error("[calendar invites]", error);
    return {
      status: "failed",
      invited: [],
      cancelled: [],
      message: "The event was saved, but the invitation emails could not be sent. Update the event with \"resendInvitations\": true to try again.",
    };
  }
}
