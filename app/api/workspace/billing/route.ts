import { handle } from "@/lib/http";
import { workspaceBilling } from "@/lib/workspace";

export async function GET(request: Request) {
  return handle("Billing", () => workspaceBilling(request));
}
