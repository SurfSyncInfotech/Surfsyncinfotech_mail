import { handle } from "@/lib/http";
import { markNotifications } from "@/lib/notifications";

export async function POST(request: Request) {
  return handle("Notifications", () => markNotifications(request));
}
