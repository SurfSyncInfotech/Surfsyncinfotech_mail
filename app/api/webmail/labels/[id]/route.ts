import { handle } from "@/lib/http";
import { deleteLabel, updateLabel } from "@/lib/webmail-extra";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Mail", () => updateLabel(request, decodeURIComponent(id)));
}

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Mail", () => deleteLabel(request, decodeURIComponent(id)));
}
