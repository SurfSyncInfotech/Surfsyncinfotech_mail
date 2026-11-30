import { auditSuccess } from "@/lib/audit";
import { readDomainBody, verifyDomain } from "@/lib/domains";

export async function POST(request: Request) {
  const parsed = await readDomainBody(request);
  if ("error" in parsed) return parsed.error;
  try {
    const result = await verifyDomain(request, parsed.body);
    await auditSuccess(request, result.status, {
      action: "domain.verify",
      entityType: "domain",
      newValues: {
        domain: (result.body as { domain?: string }).domain ?? null,
        verified: (result.body as { verified?: boolean }).verified ?? null,
      },
    });
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json({ success: false, message: "Domain service error" }, { status: 500 });
  }
}
