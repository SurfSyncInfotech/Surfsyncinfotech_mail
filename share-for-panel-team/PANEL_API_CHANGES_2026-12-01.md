# Panel API changes — live on 2026-12-01

Base URL: `https://apisyncmail.surfsyncinfotech.in`
All endpoints need `Authorization: Bearer <token>` and return `{ "success": true, ... }` or
`{ "success": false, "message": "..." }`. Full details: `API_DOCUMENTATION.md`, section
"Panel API additions (2026-12-01)". Ready-made requests: Postman collection
`SurfSync-Panel-APIs`, folder "4b. Additions 2026-12-01".

## Company admin panel

| Method | Path | Body / query | Notes |
|---|---|---|---|
| GET | `/api/workspace/forwarding` | `?mailbox=` (optional) | `forwarding[]`: `id`, `mailbox`, `destination`, `keepCopy`, `status` |
| POST | `/api/workspace/forwarding` | `{ "mailbox", "destination", "keepCopy": true }` | 201. Max 5 per mailbox. 409 duplicate, 400 to itself, 404 unknown mailbox |
| DELETE | `/api/workspace/forwarding/{id}` | – | |
| PUT | `/api/workspace/aliases/{id}` | `{ "alias"?, "mailbox"? }` | Rename and/or move to another mailbox. 409 if the address is taken or the domain isn't verified |
| DELETE | `/api/domains` | `{ "domain": "company.com" }` | 409 with `mailboxes` / `aliases` counts while still in use |
| POST | `/api/mailboxes/update` | `{ "email", "name"?, "storageGb"?, "status"?: "active" \| "suspended" }` | `storageGb` 1 … plan limit. Suspended = can't log in or send |
| GET | `/api/workspace/activity` | `?limit=50&offset=0&action=mailbox.&from=&to=` | `activity[]`, `total`. `action` is a prefix filter |

## Super admin panel

| Method | Path | Body | Notes |
|---|---|---|---|
| PUT | `/api/admin/profile` | `{ "name"?, "phone"? }` | Email can't be changed here (400). Password: `/api/auth/change-password` |

## Webmail (employee)

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/mail/send` | `{ "to", "cc"?, "bcc"?, "subject", "body", "attachments"?, "draftId"? }` | `to`/`cc`/`bcc`: one address, comma-separated string, or array (max 50 total). Bcc is hidden from others. `draftId` deletes that draft after sending |
| POST | `/api/mail/draft` | same fields, all optional | No `draftId` → creates (201). With `draftId` → replaces (200). Returns `draft.draftId` |
| POST | `/api/mail/attachments` | `multipart/form-data`, field `file` (≤ 25 MB) | 201 → `attachment: { attachmentId, name, type, size }`. Put it in `attachments` when sending |
| GET | `/api/mail/attachments/download?messageId=&attachmentId=` | Bearer header | Returns the file. Fetch with the token, then save the blob under the attachment `name`. Only the user's own messages (else 404) |
| GET | `/api/webmail/folders/custom` | – | `folders[]`: `id`, `name`, `total`, `unread`. Also in `GET /api/webmail/folders` as `custom` |
| POST | `/api/webmail/folders/custom` | `{ "name": "Projects" }` | 201. 409 duplicate or standard name (Inbox, Sent…). Max 50 |
| DELETE | `/api/webmail/folders/custom/{id}` | – | Its messages go back to the Inbox (`movedToInbox`) |
| GET | `/api/webmail/labels` | – | `labels[]`: `id`, `name`, `color`, `total` |
| POST | `/api/webmail/labels` | `{ "name", "color"?: "#2563eb" }` | 201. 409 duplicate |
| PUT | `/api/webmail/labels` | `{ "id", "name"?, "color"? }` | Rename updates every message. Also `/api/webmail/labels/{id}` |
| DELETE | `/api/webmail/labels` | `{ "id" }` | Removes it from every message too. Also `/api/webmail/labels/{id}` |

Custom folder ids work as `folder` in `POST /api/mail/list` and in `POST /api/mail/update` with `"action": "move"`.

## Changes to existing responses (only additions, nothing removed)

- `POST /api/mail/read`: `cc`, `attachments[]` (`attachmentId`, `name`, `type`, `size`), `hasAttachment`.
- `POST /api/mail/list`: always has `total` now.
- Contacts and calendar events: `id` (same value as `contactId` / `eventId`).
- **Reset a company admin's password** (2026-12-02), super admin only:
  `POST /api/admin/companies/{companyId}/reset-admin-password`, optional body `{ "sendEmail": true }`.
  Creates a new temporary password for that company's admin login and returns it **once** (`temporaryPassword`, with
  `admin` and `company`); show it to the super admin right away, it is not shown again. All of that admin's open
  sessions end and the old password stops working. With `sendEmail: true` it is also emailed to the admin
  (`emailSent` tells whether it went out; it needs the mail server and `NOTIFY_FROM_MAILBOX`). `404` when the company
  has no admin login, `403` for anyone but a super admin. Recorded in the activity log as `company.admin_password_reset`
  (the password is never logged). Use it for a company admin who lost their password: there is no other way to reset it.
- **Notifications** (2026-12-02), for super admins and company admins (the panels' bell):
  - `GET /api/notifications?status=unread|read|archived|all&limit=50&offset=0` → `total`, `unread` (the badge number) and
    `notifications[]`: `id`, `type`, `title`, `message`, `priority` (`low|normal|high|urgent`), `status`, `actionUrl`, `data`,
    `createdAt`, `readAt`. Newest first. The default (`all`) hides archived ones. Each user sees only their own.
  - `POST /api/notifications/read` with `{ "ids": ["ntf_..."] }` (up to 200) or `{ "all": true }`; add
    `"status": "archived"` to archive instead of just marking read. Returns `updated`.
  - Created automatically when a customer **pays for a plan** and the workspace is created:
    - every super admin gets `order.paid` (priority `high`, or `urgent` when the buyer's sign-in email could not be sent):
      company, plan, amount with GST, what the plan includes, the company admin's name, email and phone, the domain
      status, whether the sign-in details were emailed, and the payment reference. No password is ever in a
      notification. `data` has `orderId`, `paymentReference`, `companyId`, `planId`, `planName`, `amountInr`,
      `adminEmail`, `domain`, `domainState` (`added`, `exists`, `other`, `failed`, `none`) and `loginEmailSent`.
      The order id is the `paymentId` for `POST /api/onboarding/complete`, which shows the sign-in details once
      (use it when `loginEmailSent` is false).
    - the buying company admin gets `workspace.ready`: the plan, what it includes, the amount paid and the domain steps.
  - **The domain typed at checkout is added to the new company automatically** (unverified, with its DNS records), so it is
    listed under Domains straight away. The company admin adds the DNS records and presses Verify; mailboxes can only be
    created on verified domains. If the domain already belongs to another company, the order still succeeds and the
    super admin is told (`domainState: "other"`).
  - **The buyer is emailed their sign-in details** (login link, email, temporary password, DNS steps) when the workspace is
    created. A buyer who already had an account is told to use their existing password.
  - **Emails** go out as well when `NOTIFY_FROM_MAILBOX` (an existing mailbox on the mail server) is set on the API server:
    to the billing and sales addresses from the platform settings (or every super admin if neither is set), and a
    confirmation to the buyer. Passwords are never included. A problem with a notification can never fail an order.
- **Calendar dates and timezones**: `startAt`, `endAt` and the `from` / `to` filters accept ISO dates. A value with an offset
  or `Z` (for example `2026-12-10T22:00:00+05:30`, or `new Date(...).toISOString()`) is used exactly as sent. A value
  **without** a timezone (`2026-12-10T22:00`, `2026-12-10 22:00:00`, or just `2026-12-10`, which means midnight) is the
  user's own local time in their timezone setting (`preferences.timezone`, default `Asia/Kolkata`), not the server's
  (UTC). Responses always return UTC with `Z`; convert them to local time for display.
- **No duplicate events**: creating an event with the same title, start, end and all-day flag as one that already exists for
  that user returns the existing event (`200`, `"duplicate": true`, no invitations) instead of creating a copy.
- **Calendar attendees and invitations** (2026-12-01): `POST` and `PUT /api/webmail/calendar/events` accept
  `"attendees": ["a@company.com", "b@gmail.com"]` (up to 50; also a comma-separated string). Each event returns
  `attendees`. With the mail server connected, attendees get an email **from the organizer's mailbox** with an
  `invite.ics` calendar file (Gmail, Outlook and phones show "Add to calendar"):
  - create: everyone is invited;
  - update: if the title, time, place or description changed, everyone gets an updated invitation; otherwise only
    newly added attendees are invited; removed attendees get a cancellation;
  - delete: all attendees get a cancellation;
  - `"resendInvitations": true` in a `PUT` sends the invitation to all attendees again.
  The response has `invitations`: `{ "status": "none" | "sent" | "skipped" | "failed", "invited": [...], "cancelled": [...], "message"? }`.
  The event is always saved; `failed` only means the emails could not be sent (show the `message`). Replies
  (yes/no) arrive as normal emails in the organizer's inbox; they do not change the event automatically.
- `GET /PUT /api/webmail/settings`: `vacation`:
  `{ "enabled": true, "subject": "Out of office", "message": "...", "fromDate": "2026-12-01", "toDate": "2026-12-10" }`.
  Dates optional (`YYYY-MM-DD`); `message` required when enabled.

## Errors worth handling in the UI

- `401` login expired → back to login. `403` wrong role.
- `409` conflict (duplicate, in use, limit reached) → show `message`.
- `502` the mail server refused or was unreachable → nothing was saved; "try again".

## Questions back to you

1. Forwarding is per mailbox. Do you also need per-domain forwarding?
2. You mentioned "real IDs" — contacts and events now return `id`. Is anything else missing?
