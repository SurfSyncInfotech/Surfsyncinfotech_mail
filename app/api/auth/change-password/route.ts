import { changePassword } from "@/lib/account";
import { handle } from "@/lib/http";

export async function POST(request: Request) {
  return handle("Auth", () => changePassword(request));
}
