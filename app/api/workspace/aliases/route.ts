import { handle } from "@/lib/http";
import { createAlias, listAliases } from "@/lib/workspace";

export async function GET(request: Request) {
  return handle("Alias", () => listAliases(request));
}

export async function POST(request: Request) {
  return handle("Alias", () => createAlias(request));
}
