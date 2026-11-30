import { handle } from "@/lib/http";
import { folders } from "@/lib/webmail";

export async function GET(request: Request) {
  return handle("Mail", () => folders(request));
}
