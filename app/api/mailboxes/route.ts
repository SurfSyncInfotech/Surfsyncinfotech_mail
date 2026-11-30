import { auditSuccess } from "@/lib/audit";
import { createMailbox } from "@/lib/mailboxes";

export async function POST(request: Request) {
  try {
    const result = await createMailbox(request);
    await auditSuccess(request, result.status, {
      action: "mailbox.create",
      entityType: "mailbox",
      newValues: { email: (result.body as { mailbox?: { email?: string } }).mailbox?.email ?? null },
    });
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json({ success: false, message: "Mailbox service error" }, { status: 500 });
  }
}
