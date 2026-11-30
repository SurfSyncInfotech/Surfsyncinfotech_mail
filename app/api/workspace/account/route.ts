import { updateWorkspaceAccount, workspaceAccount } from "@/lib/account";
import { handle } from "@/lib/http";

export async function GET(request: Request) {
  return handle("Account", () => workspaceAccount(request));
}

export async function PUT(request: Request) {
  return handle("Account", () => updateWorkspaceAccount(request));
}
