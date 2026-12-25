import { NextResponse } from "next/server";
import { ZodError } from "zod";

/** Ensures API routes always return valid JSON on failure instead of letting
 * Next.js's default (HTML/empty) error response reach the frontend's
 * res.json() call. */
/** 415 response unless the request declares application/json; null when it does. */
export function jsonContentTypeError(request: Request): Response | null {
  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType === "application/json") return null;
  return NextResponse.json({ error: "请求内容必须是 JSON。" }, { status: 415 });
}

export function errorResponse(err: unknown) {
  if (err instanceof ZodError) {
    return NextResponse.json({ error: "Invalid request", issues: err.issues }, { status: 400 });
  }
  const message = err instanceof Error ? err.message : String(err);
  return NextResponse.json({ error: message }, { status: 500 });
}
