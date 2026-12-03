import { handle } from "@/lib/http";
import { listNotifications } from "@/lib/notifications";

export async function GET(request: Request) {
  return handle("Notifications", () => listNotifications(request));
}
