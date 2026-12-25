import { NextResponse } from "next/server";

// Exactly a loopback name or address, with an optional port; anything else (a LAN address, or a
// domain that a DNS-rebinding page points at 127.0.0.1) is refused.
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null; // "null" (an opaque origin) or garbage
  }
}

/**
 * 403 response unless the request comes from this machine: the Host header names a loopback host
 * and, when an Origin header is present, its host equals the Host header. null when it does.
 */
export function localOnlyError(request: Request): Response | null {
  const host = request.headers.get("host")?.trim() ?? "";
  const origin = request.headers.get("origin");
  const local = LOCAL_HOST.test(host) && (origin === null || originHost(origin) === host.toLowerCase());
  return local ? null : NextResponse.json({ error: "只允许从本机访问。" }, { status: 403 });
}
