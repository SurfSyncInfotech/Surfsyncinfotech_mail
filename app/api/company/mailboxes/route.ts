import { handle } from "@/lib/http";
import { companyMailboxes } from "@/lib/workspace";

export async function GET(request: Request) {
  return handle("Mailbox", () => companyMailboxes(request));
}
