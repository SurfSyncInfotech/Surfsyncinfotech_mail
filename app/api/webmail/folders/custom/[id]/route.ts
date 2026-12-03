import { handle } from "@/lib/http";
import { deleteFolder } from "@/lib/webmail-extra";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Mail", () => deleteFolder(request, decodeURIComponent(id)));
}
