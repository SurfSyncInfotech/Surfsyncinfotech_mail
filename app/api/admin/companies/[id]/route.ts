import { companyDetail } from "@/lib/admin-panel";
import { handle } from "@/lib/http";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Admin", () => companyDetail(request, decodeURIComponent(id)));
}
