import { handle } from "@/lib/http";
import { deleteForwarding } from "@/lib/panel-extra";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Forwarding", () => deleteForwarding(request, decodeURIComponent(id)));
}
