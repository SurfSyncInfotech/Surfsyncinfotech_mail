import { auditSuccess } from "@/lib/audit";
import { addDomain, readDomainBody } from "@/lib/domains";
import { handle } from "@/lib/http";
import { removeDomain } from "@/lib/panel-extra";

export async function POST(request: Request) {
  const parsed = await readDomainBody(request);
  if ("error" in parsed) return parsed.error;
  try {
    const result = await addDomain(request, parsed.body);
    await auditSuccess(request, result.status, {
      action: "domain.add",
      entityType: "domain",
      newValues: { domain: (result.body as { domain?: string }).domain ?? null },
    });
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json({ success: false, message: "Domain service error" }, { status: 500 });
  }
}

/** Remove a domain: body { "domain": "company.com" }. Refused while mailboxes or aliases still use it. */
export async function DELETE(request: Request) {
  return handle("Domain", () => removeDomain(request));
}
