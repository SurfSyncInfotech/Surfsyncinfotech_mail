import { handle } from "@/lib/http";
import { updateMail } from "@/lib/webmail";

export async function POST(request: Request) {
  return handle("Mail", () => updateMail(request));
}
