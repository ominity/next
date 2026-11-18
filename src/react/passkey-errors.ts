import { OminityActionError } from "../actions/client.js";

/**
 * Passkey failures under one spelling. Sign-in (`useAuth().signInWithPasskey`) and management (`usePasskeys`) reach
 * Ominity differently, so the same problem can arrive as `channel.url_not_allowed` or `PASSKEY_NOT_AVAILABLE`;
 * `passkeyErrorCode` maps both.
 */
export type OminityPasskeyErrorCode =
  /** The user closed the browser's prompt, it timed out, or there was no passkey to pick: not a failure to report. */
  | "PASSKEY_CANCELLED"
  /** Email-first sign-in: this email has no passkey on this site. Offer an emailed code instead. */
  | "NO_PASSKEYS"
  /** Ominity checked the passkey and turned it down. */
  | "INVALID_PASSKEY"
  /** Adding: this device already holds a passkey for the user. */
  | "PASSKEY_ALREADY_ADDED"
  /** Adding needs a sign-in from the last ten minutes: ask the user to sign in again first. */
  | "PASSKEY_REAUTHENTICATION_REQUIRED"
  /** The page's origin isn't one of the channel's domains in Ominity, or the auth client lacks the `passkey` grant. */
  | "PASSKEY_NOT_AVAILABLE"
  /** Too many attempts; `OminityActionError.retryAfter` says how long to wait when Ominity sends it. */
  | "PASSKEY_RATE_LIMITED"
  | "PASSKEY_FAILED";

const BY_CODE: Readonly<Record<string, OminityPasskeyErrorCode>> = {
  PASSKEY_CANCELLED: "PASSKEY_CANCELLED",
  NO_PASSKEYS: "NO_PASSKEYS",
  INVALID_PASSKEY: "INVALID_PASSKEY",
  PASSKEY_ALREADY_ADDED: "PASSKEY_ALREADY_ADDED",
  PASSKEY_NOT_AVAILABLE: "PASSKEY_NOT_AVAILABLE",
  PASSKEY_RATE_LIMITED: "PASSKEY_RATE_LIMITED",
  "passkey.reauthentication_required": "PASSKEY_REAUTHENTICATION_REQUIRED",
  "passkey.rp_id_mismatch": "PASSKEY_NOT_AVAILABLE",
  "passkey.channel_required": "PASSKEY_NOT_AVAILABLE",
  "channel.url_not_allowed": "PASSKEY_NOT_AVAILABLE",
};

/** What went wrong with a passkey sign-in or change, from the error `useAuth` or `usePasskeys` rejected with. */
export function passkeyErrorCode(error: unknown): OminityPasskeyErrorCode {
  if (!(error instanceof OminityActionError)) return "PASSKEY_FAILED";

  const mapped = BY_CODE[error.code]
    ?? (typeof error.details === "object" && error.details !== null
      ? BY_CODE[String((error.details as { readonly reason?: unknown }).reason ?? "")]
      : undefined);
  if (mapped) return mapped;
  return error.status === 429 ? "PASSKEY_RATE_LIMITED" : "PASSKEY_FAILED";
}
