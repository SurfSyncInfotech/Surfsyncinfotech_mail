import { getSettings, putSettings } from "@/lib/admin-panel";
import { handle } from "@/lib/http";

export async function GET(request: Request) {
  return handle("Admin", () => getSettings(request));
}

export async function PUT(request: Request) {
  return handle("Admin", () => putSettings(request));
}
