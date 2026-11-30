import { auditSuccess } from "@/lib/audit";
import { resetMailboxPassword } from "@/lib/mailboxes";

export async function POST(request: Request) {
  try {
    const result = await resetMailboxPassword(request);
    await auditSuccess(request, result.status, {
      action: "mailbox.reset_password",
      entityType: "mailbox",
      newValues: { email: (result.body as { email?: string }).email ?? null },
    });
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json({ success: false, message: "Mailbox service error" }, { status: 500 });
  }
}
