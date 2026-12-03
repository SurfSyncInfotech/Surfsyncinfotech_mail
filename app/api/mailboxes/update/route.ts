import { handle } from "@/lib/http";
import { updateMailbox } from "@/lib/panel-extra";

export async function POST(request: Request) {
  return handle("Mailbox", () => updateMailbox(request));
}
