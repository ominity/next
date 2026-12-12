import type { Account, SocialProvider } from "@ominity/api-typescript/channel";

/** The signed-in user (`GET account`). */
export type OminityAuthUser = Account;

/**
 * What the auth routes answer. Tokens never leave the server; this is all the browser learns about the session.
 *
 * - `anonymous`: nobody is signed in.
 * - `authenticated`: `user` is signed in until `expiresAt` (refreshed by the server as needed).
 * - `mfa_required`: a password sign-in needs its second step (`methods`: `authenticator`, `sms`, `email`, …).
 * - `verification_required`: a sign-up needs its email verified first.
 */
export type OminityAuthState =
  | { readonly status: "anonymous" }
  | { readonly status: "authenticated"; readonly user: OminityAuthUser; readonly expiresAt: string }
  | { readonly status: "mfa_required"; readonly methods: ReadonlyArray<string>; readonly email?: string | undefined }
  | {
    readonly status: "verification_required";
    readonly email: string;
    readonly expiresAt: string | null;
    readonly resendAvailableAt: string | null;
  };

export type OminitySocialProvider = Pick<SocialProvider, "id" | "name" | "icon">;

/** The body of a failed package route: `error` is safe to show, `code` is the API's code when it gave one. */
export interface OminityRouteErrorBody {
  readonly error: string;
  readonly code: string;
  readonly details?: {
    readonly fields?: Readonly<Record<string, ReadonlyArray<string>>>;
    readonly retryAfter?: number;
    readonly executionId?: string;
  };
}

/** The fields of `POST auth/register` (the Channel API's `auth/sign-up`). */
export interface OminitySignUpInput {
  readonly email: string;
  /** Optional when the channel signs in without passwords. */
  readonly password?: string | undefined;
  readonly firstName?: string | undefined;
  readonly lastName?: string | undefined;
  readonly language?: string | undefined;
  /** E.164 (`+32470123456`). */
  readonly phone?: string | undefined;
  readonly marketingConsent?: boolean | undefined;
}
