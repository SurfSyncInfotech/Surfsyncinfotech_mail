import { handle } from "@/lib/http";
import { workspaceActivity } from "@/lib/panel-extra";

export async function GET(request: Request) {
  return handle("Activity", () => workspaceActivity(request));
}
