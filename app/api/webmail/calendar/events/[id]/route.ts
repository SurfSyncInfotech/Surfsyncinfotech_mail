import { handle } from "@/lib/http";
import { deleteEvent, updateEvent } from "@/lib/webmail";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Calendar", () => updateEvent(request, decodeURIComponent(id)));
}

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Calendar", () => deleteEvent(request, decodeURIComponent(id)));
}
