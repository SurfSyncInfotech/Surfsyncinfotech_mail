import { handle } from "@/lib/http";
import { createContact, listContacts } from "@/lib/webmail";

export async function GET(request: Request) {
  return handle("Contacts", () => listContacts(request));
}

export async function POST(request: Request) {
  return handle("Contacts", () => createContact(request));
}
