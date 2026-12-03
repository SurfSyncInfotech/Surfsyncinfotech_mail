import { revalidateTag } from "next/cache";
import { changePlan } from "@/lib/catalog";
import { PLANS_TAG } from "@/lib/public-plans";
import { authConfigured } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { sessionActive } from "@/lib/session";
import { readAuthToken } from "@/lib/token";

export async function POST(request: Request) {
  if (!authConfigured()) {
    return Response.json({ success: false, message: "Plans are not configured." }, { status: 503 });
  }
  const token = readAuthToken(request.headers.get("authorization"));
  if (!token) {
    return Response.json({ success: false, message: "A valid login token is required" }, { status: 401 });
  }
  if (token.role !== "super_admin") {
    return Response.json({ success: false, message: "Only a Super Admin can change plans" }, { status: 403 });
  }
  try {
    if (!(await sessionActive(token, request))) {
      return Response.json({ success: false, message: "This session has ended. Log in again." }, { status: 401 });
    }
  } catch {
    return Response.json({ success: false, message: "Plans service error" }, { status: 500 });
  }
  let body: Record<string, unknown> = {};
  const raw = await request.text();
  if (raw.length) {
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return Response.json({ success: false, message: "Request body must be JSON" }, { status: 400 });
    }
  }
  try {
    const result = await changePlan(body);
    if (result.status < 300) {
      // Show the change on the public website straight away (home, pricing, plan and checkout pages).
      revalidateTag(PLANS_TAG, { expire: 0 });
      const plan = (result.body as { plan?: { planId?: string } }).plan;
      await audit(request, {
        userId: token.sub,
        companyId: null,
        action: `plan.${String(body.action ?? "").toLowerCase()}`,
        entityType: "plan",
        entityId: plan?.planId ?? null,
        newValues: { ...body },
      });
    }
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json({ success: false, message: "Plans service error" }, { status: 500 });
  }
}
