import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { AppError, englishErrorText, errorInfo, toErrorInfo, type ErrorCode, type ErrorInfo, type ErrorParams } from "@/lib/errors";

/**
 * The body of every failed API response: `error` is the code (with its parameters) that the page turns
 * into text in the interface language; `message` is the same error in English, for logs and curl.
 */
export type ErrorBody = { error: ErrorInfo; message: string };

/** A failed JSON response carrying `info`. `extra` adds fields next to it (e.g. which inputs were wrong). */
export function errorInfoResponse(info: ErrorInfo, status: number, extra?: Record<string, unknown>) {
  const body: ErrorBody = { error: info, message: englishErrorText(info) };
  return NextResponse.json({ ...extra, ...body }, { status });
}

/** A failed JSON response for one error code. */
export function errorCodeResponse(code: ErrorCode, status: number, params?: ErrorParams, extra?: Record<string, unknown>) {
  return errorInfoResponse(errorInfo(code, params), status, extra);
}

/** 415 response unless the request declares application/json; null when it does. */
export function jsonContentTypeError(request: Request): Response | null {
  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType === "application/json") return null;
  return errorCodeResponse("JSON_REQUIRED", 415);
}

/** Ensures API routes always return a coded JSON error instead of letting
 * Next.js's default (HTML/empty) error response reach the frontend's
 * res.json() call. */
export function errorResponse(err: unknown) {
  if (err instanceof ZodError) return errorCodeResponse("INVALID_REQUEST", 400, undefined, { issues: err.issues });
  if (err instanceof AppError) return errorInfoResponse(err.info, err.status);
  return errorInfoResponse(toErrorInfo(err), 500);
}
