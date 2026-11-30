import { handle } from "@/lib/http";
import { inviteTeamMember } from "@/lib/workspace";

export async function POST(request: Request) {
  return handle("Team", () => inviteTeamMember(request));
}
