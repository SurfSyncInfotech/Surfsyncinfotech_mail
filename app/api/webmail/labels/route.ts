import { handle } from "@/lib/http";
import { createLabel, deleteLabel, listLabels, updateLabel } from "@/lib/webmail-extra";

export async function GET(request: Request) {
  return handle("Mail", () => listLabels(request));
}

export async function POST(request: Request) {
  return handle("Mail", () => createLabel(request));
}

export async function PUT(request: Request) {
  return handle("Mail", () => updateLabel(request));
}

export async function DELETE(request: Request) {
  return handle("Mail", () => deleteLabel(request));
}
