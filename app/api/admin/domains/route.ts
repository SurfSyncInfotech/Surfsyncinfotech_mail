import { listDomains } from "@/lib/admin-panel";
import { handle } from "@/lib/http";

export async function GET(request: Request) {
  return handle("Admin", () => listDomains(request));
}
