import { me } from "@/lib/account";
import { handle } from "@/lib/http";

export async function GET(request: Request) {
  return handle("Auth", () => me(request));
}
