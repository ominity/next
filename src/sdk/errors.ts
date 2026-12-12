import { OminityApiError } from "@ominity/api-typescript/channel";

import { OminityActionError } from "../actions/client.js";

/**
 * Turns anything a Channel API call (or a package route) throws into an `OminityActionError`. `code` is the API's
 * machine code (`validation_failed`, `invalid_grant`, `subscription.next_period_locked`, …), or `connection_error`,
 * `timeout` and `aborted` without an answer; field messages are on `error.fields`, the execution on
 * `error.details.executionId`.
 */
export function toOminitySdkError(error: unknown): OminityActionError {
  if (error instanceof OminityActionError) return error;

  if (error instanceof OminityApiError) {
    return new OminityActionError(error.detail || error.title || error.message, error.status, error.code, {
      title: error.title,
      ...(error.fields ? { fields: error.fields } : {}),
      ...(typeof error.retryAfter === "number" ? { retryAfter: error.retryAfter } : {}),
      ...(error.executionId ? { executionId: error.executionId } : {}),
      ...(error.mfa ? { mfa: { methods: error.mfa.methods } } : {}),
    });
  }

  if (typeof error === "object" && error !== null) {
    const structured = error as { message?: unknown; status?: unknown; code?: unknown; details?: unknown; name?: unknown };
    if (typeof structured.message === "string" && typeof structured.status === "number" && typeof structured.code === "string") {
      return new OminityActionError(structured.message, structured.status, structured.code, structured.details);
    }
    if (structured.name === "AbortError") {
      return new OminityActionError("The request was cancelled.", 0, "aborted");
    }
  }

  return new OminityActionError(
    error instanceof Error ? error.message : "The request could not be completed.",
    0,
    "request_failed",
  );
}

/** The JSON body a package route answers for a failure (`{ error, code, details }`), with its status. */
export function toOminityErrorResponse(error: unknown, headers?: HeadersInit): Response {
  const failure = toOminitySdkError(error);
  const status = failure.status >= 400 && failure.status < 600 ? failure.status : 502;
  const details = typeof failure.details === "object" && failure.details !== null
    ? Object.fromEntries(Object.entries(failure.details as Record<string, unknown>).filter(([key]) => key !== "title" && key !== "mfa"))
    : undefined;
  const response = Response.json(
    {
      error: status >= 500 ? "Ominity could not be reached. Please try again." : failure.message,
      code: failure.code,
      ...(details && Object.keys(details).length > 0 ? { details } : {}),
    },
    { status, headers: { "Cache-Control": "no-store" } },
  );
  if (headers) new Headers(headers).forEach((value, key) => response.headers.append(key, value));
  if (failure.retryAfter) response.headers.set("Retry-After", String(failure.retryAfter));
  return response;
}

/** True for the `401 preview.invalid` / `preview.expired` answers of a preview that ended. */
export function isOminityPreviewEnded(error: unknown): boolean {
  const code = error instanceof OminityApiError || error instanceof OminityActionError ? error.code : undefined;
  return code === "preview.invalid" || code === "preview.expired";
}
