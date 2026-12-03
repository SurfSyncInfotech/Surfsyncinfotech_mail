import { downloadMailAttachment } from "@/lib/mail";

export async function GET(request: Request) {
  try {
    return await downloadMailAttachment(request);
  } catch {
    return Response.json({ success: false, message: "Mail service error" }, { status: 500 });
  }
}
