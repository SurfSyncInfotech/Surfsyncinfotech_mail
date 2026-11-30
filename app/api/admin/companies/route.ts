import { adminCompanies } from "@/lib/companies";
import { createCompany } from "@/lib/admin-panel";
import { superAdminGate } from "@/lib/guard";
import { handle } from "@/lib/http";

export async function GET(request: Request) {
  const denied = await superAdminGate(request);
  if (denied) return denied;
  try {
    return Response.json(await adminCompanies());
  } catch {
    return Response.json({ success: false, message: "Admin service error" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handle("Admin", () => createCompany(request));
}
