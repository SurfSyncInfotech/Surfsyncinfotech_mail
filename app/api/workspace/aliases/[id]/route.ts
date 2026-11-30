import { handle } from "@/lib/http";
import { deleteAlias } from "@/lib/workspace";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Alias", () => deleteAlias(request, decodeURIComponent(id)));
}
