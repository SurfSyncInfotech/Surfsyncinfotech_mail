import { audit } from "@/lib/audit";
import { authConfigured, loginAccount } from "@/lib/auth";

export async function POST(request: Request) {
  if (!authConfigured()) {
    return Response.json({ success: false, message: "Auth is not configured." }, { status: 503 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ success: false, message: "Request body must be JSON" }, { status: 400 });
  }
  try {
    const result = await loginAccount(body);
    const user = (result.body as { user?: { userId?: string } }).user;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 160) : "";
    await audit(request, {
      userId: user?.userId ?? null,
      companyId: user?.userId ? undefined : null,
      action: result.status === 200 ? "auth.login" : "auth.login_failed",
      entityType: "user",
      entityId: user?.userId ?? null,
      newValues: result.status === 200 ? null : { email, status: result.status },
    });
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json({ success: false, message: "Auth service error" }, { status: 500 });
  }
}
