import { handle } from "@/lib/http";
import { createForwarding, listForwarding } from "@/lib/panel-extra";

export async function GET(request: Request) {
  return handle("Forwarding", () => listForwarding(request));
}

export async function POST(request: Request) {
  return handle("Forwarding", () => createForwarding(request));
}
