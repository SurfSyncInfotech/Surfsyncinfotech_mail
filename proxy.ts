import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * CORS for the panels (for example https://mailapp.surfsyncinfotech.in), which call this API from the browser.
 * Only the exact origins listed in PANEL_CORS_ORIGINS (comma-separated) are allowed. Empty = no change at all.
 * No cookies are involved: the panels send "Authorization: Bearer <token>".
 * /api/admin/orders keeps its own ADMIN_CORS_ORIGIN handling and is not touched here.
 */
const METHODS = "GET, POST, PUT, DELETE, OPTIONS";
const HEADERS = "Authorization, Content-Type";

function allowedOrigins() {
  return (process.env.PANEL_CORS_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter((item) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(item));
}

export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/api/admin/orders")) return NextResponse.next();
  const origin = request.headers.get("origin") ?? "";
  const allowed = origin !== "" && allowedOrigins().includes(origin);

  if (request.method === "OPTIONS") {
    // Preflight from an allowed panel: answer here. Anyone else gets the normal response, without permission.
    if (!allowed) return NextResponse.next();
    return new NextResponse(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": METHODS,
        "Access-Control-Allow-Headers": HEADERS,
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      },
    });
  }

  const response = NextResponse.next();
  if (allowed) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.append("Vary", "Origin");
  }
  return response;
}

export const config = {
  matcher: "/api/:path*",
};
