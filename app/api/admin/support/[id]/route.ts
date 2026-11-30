import { handle } from "@/lib/http";
import { updateEnquiry } from "@/lib/support";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Support", () => updateEnquiry(request, decodeURIComponent(id)));
}
