import { handle } from "@/lib/http";
import { submitEnquiry } from "@/lib/support";

export async function POST(request: Request) {
  return handle("Support", () => submitEnquiry(request));
}
