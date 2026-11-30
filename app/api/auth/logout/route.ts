import { logout } from "@/lib/account";
import { handle } from "@/lib/http";

export async function POST(request: Request) {
  return handle("Auth", () => logout(request));
}
