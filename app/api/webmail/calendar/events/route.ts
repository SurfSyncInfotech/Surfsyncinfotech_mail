import { handle } from "@/lib/http";
import { createEvent, listEvents } from "@/lib/webmail";

export async function GET(request: Request) {
  return handle("Calendar", () => listEvents(request));
}

export async function POST(request: Request) {
  return handle("Calendar", () => createEvent(request));
}
