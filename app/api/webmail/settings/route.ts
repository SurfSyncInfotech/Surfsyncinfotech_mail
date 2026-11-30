import { handle } from "@/lib/http";
import { getSettings, putSettings } from "@/lib/webmail";

export async function GET(request: Request) {
  return handle("Settings", () => getSettings(request));
}

export async function PUT(request: Request) {
  return handle("Settings", () => putSettings(request));
}
