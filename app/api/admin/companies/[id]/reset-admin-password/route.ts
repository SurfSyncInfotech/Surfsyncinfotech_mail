import { handle } from "@/lib/http";
import { resetCompanyAdminPassword } from "@/lib/panel-extra";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Admin", () => resetCompanyAdminPassword(request, decodeURIComponent(id)));
}
