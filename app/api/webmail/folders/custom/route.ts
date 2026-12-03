import { handle } from "@/lib/http";
import { createFolder, listCustomFolders } from "@/lib/webmail-extra";

export async function GET(request: Request) {
  return handle("Mail", () => listCustomFolders(request));
}

export async function POST(request: Request) {
  return handle("Mail", () => createFolder(request));
}
