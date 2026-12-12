import type { Account, MfaMethodOption, SocialProvider } from "@ominity/api-typescript/channel";

/** The signed-in user (`GET account`). */
export type OminityAuthUser = Account;

/** A method the second step of a sign-in can use, with where its code goes (`•••• 56` for `sms`). */
export type OminityMfaMethodOption = MfaMethodOption;

/**
 * What the auth routes answer. Tokens never leave the server; this is all the browser learns about the session.
 *
 * - `anonymous`: nobody is signed in.
 * - `authenticated`: `user` is signed in until `expiresAt` (refreshed by the server as needed).
 * - `mfa_required`: a password sign-in needs its second step (`methods`: `authenticator`, `sms`, `email`,
 *   `recovery_code`, each with a `hint`).
 * - `verification_required`: an emailed code finishes the sign-up (it confirms the address and signs in).
 */
export type OminityAuthState =
  | { readonly status: "anonymous" }
  | { readonly status: "authenticated"; readonly user: OminityAuthUser; readonly expiresAt: string }
  | { readonly status: "mfa_required"; readonly methods: ReadonlyArray<OminityMfaMethodOption>; readonly email?: string | undefined }
  | {
    readonly status: "verification_required";
    readonly email: string;
    readonly expiresAt: string | null;
    readonly resendAvailableAt: string | null;
  };

/** A social sign-in provider; `provider` (`google`) is what `socialSignInUrl()` takes. */
export type OminitySocialProvider = Pick<SocialProvider, "id" | "provider" | "name" | "icon">;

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
  /** International format (`+32470123456`); stored in E.164. */
  readonly phone?: string | undefined;
  /** The consent topics ticked on the form (keys or ids). */
  readonly marketingTopics?: ReadonlyArray<string | number> | undefined;
  /** The consent wording the visitor saw. */
  readonly consentText?: string | undefined;
}
