import { handle } from "@/lib/http";
import { listEnquiries } from "@/lib/support";

export async function GET(request: Request) {
  return handle("Support", () => listEnquiries(request));
}
