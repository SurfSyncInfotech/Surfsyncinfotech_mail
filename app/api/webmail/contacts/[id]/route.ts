import { handle } from "@/lib/http";
import { deleteContact, updateContact } from "@/lib/webmail";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Contacts", () => updateContact(request, decodeURIComponent(id)));
}

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle("Contacts", () => deleteContact(request, decodeURIComponent(id)));
}
