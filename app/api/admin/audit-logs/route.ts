import { auditLogs } from "@/lib/admin-panel";
import { handle } from "@/lib/http";

export async function GET(request: Request) {
  return handle("Admin", () => auditLogs(request));
}
