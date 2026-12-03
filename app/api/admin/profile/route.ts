import { handle } from "@/lib/http";
import { updateAdminProfile } from "@/lib/panel-extra";

export async function PUT(request: Request) {
  return handle("Profile", () => updateAdminProfile(request));
}
