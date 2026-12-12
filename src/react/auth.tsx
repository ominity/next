"use client";

import type { EmailCodeSent } from "@ominity/api-typescript/channel";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { OminityActionError } from "../actions/client.js";
import { pathWithReturnTo } from "../auth/return-to.js";
import type { OminityAuthState, OminityAuthUser, OminitySignUpInput, OminitySocialProvider } from "../auth/types.js";
import { toOminitySdkError } from "../sdk/errors.js";
import { useOminityClients } from "../sdk/react.js";
import { jsonBody, requestRoute } from "./http.js";
import { getPasskeyCredential, type OminityPasskeyOptionsJSON } from "./webauthn.js";

export type { OminityAuthState, OminityAuthUser, OminitySignUpInput, OminitySocialProvider };

export type OminityAuthStatus = "loading" | OminityAuthState["status"];

export interface OminityAuthContextValue {
  /** `loading` until the first answer of `GET /api/auth/me`. */
  readonly status: OminityAuthStatus;
  readonly ready: boolean;
  /** The signed-in user (`GET account`), null otherwise. */
  readonly user: OminityAuthUser | null;
  readonly expiresAt: string | null;
  /** During `mfa_required`: the methods the user can finish with (`authenticator`, `sms`, `email`, …). */
  readonly mfaMethods: ReadonlyArray<string>;
  /** During `verification_required`: the address a verification email went to. */
  readonly verification: {
    readonly email: string;
    readonly expiresAt: string | null;
    readonly resendAvailableAt: string | null;
  } | null;
  readonly pending: boolean;
  readonly error: OminityActionError | null;
  /** Password sign-in; answers `mfa_required` when a second step is needed. */
  signIn(input: { readonly email: string; readonly password: string }): Promise<OminityAuthState>;
  /**
   * Sign-up. Signs in straight away when the channel needs no verification, otherwise answers
   * `verification_required` (the email holds a link to `confirmEmailVerification`).
   */
  register(input: OminitySignUpInput & { readonly redirectUrl?: string | undefined }): Promise<OminityAuthState>;
  /** Sends a verification email again. */
  resendVerification(input: { readonly email: string; readonly redirectUrl?: string | undefined }): Promise<void>;
  /** Confirms the email from a verification link (`token`, `email` from its query). */
  confirmEmailVerification(input: { readonly token: string; readonly email?: string | undefined }): Promise<OminityAuthState>;
  /**
   * Emails a sign-in code (and, with `redirectUrl`, a link to it carrying `#email=&code=` in the fragment; see
   * `readEmailCodeLink`). Called straight on the Channel API with the publishable key.
   */
  sendEmailCode(email: string, options?: { readonly redirectUrl?: string | undefined }): Promise<{ readonly expiresAt: string; readonly resendAvailableAt: string }>;
  verifyEmailCode(input: { readonly email: string; readonly code: string }): Promise<OminityAuthState>;
  /**
   * Email-first sign-in: whether the email has a passkey on this site. The challenge is kept for the
   * `signInWithPasskey({ email })` that usually follows.
   */
  checkPasskeys(email: string): Promise<{ readonly hasPasskeys: boolean }>;
  /**
   * Sign-in with a passkey: asks the browser, then signs in. Without `email` any passkey of the site can be picked;
   * `conditional` offers passkeys in the email field's autofill (call it on page load). Cancelling rejects with
   * `PASSKEY_CANCELLED`.
   */
  signInWithPasskey(input?: {
    readonly email?: string | undefined;
    readonly conditional?: boolean | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<OminityAuthState>;
  /** Signs out here and at Ominity (the tokens are revoked). */
  signOut(): Promise<void>;
  /** During `mfa_required`: sends a code by `email` or `sms`. */
  sendMfaCode(method: string): Promise<void>;
  verifyMfa(method: string, code: string): Promise<OminityAuthState>;
  verifyRecoveryCode(code: string): Promise<OminityAuthState>;
  /** Emails a reset link to `redirectUrl` (with `?token=&email=`). Answers the same whether or not the email is known. */
  requestPasswordReset(input: { readonly email: string; readonly redirectUrl: string }): Promise<void>;
  resetPassword(input: { readonly email: string; readonly token: string; readonly password: string }): Promise<void>;
  /** The social sign-in providers of the channel. */
  listSocialProviders(): Promise<ReadonlyArray<OminitySocialProvider>>;
  /** Where to send the browser for a social sign-in; it comes back on `returnTo`. */
  socialSignInUrl(providerId: string, returnTo?: string): string;
  /** Where to send the browser for the channel's hosted sign-in page (PKCE); it comes back on `returnTo`. */
  hostedSignInUrl(returnTo?: string, options?: { readonly screen?: "sign-in" | "sign-up" | undefined }): string;
  refresh(): Promise<OminityAuthState>;
  /** Replaces the signed-in user after an update. */
  setUser(user: OminityAuthUser): void;
}

export interface OminityAuthOptions {
  /** Where the auth routes are mounted. Defaults to `/api/auth`. */
  readonly basePath?: string | undefined;
}

interface KeptChallenge {
  readonly email: string | undefined;
  readonly challengeId: string;
  readonly expiresAt: string;
  readonly publicKey: OminityPasskeyOptionsJSON;
}

const AuthContext = createContext<OminityAuthContextValue | null>(null);

function pageOrigin(): string {
  return typeof window === "undefined" ? "" : window.location.origin;
}

export function OminityAuthStateProvider({ children, options = {} }: { readonly children: ReactNode; readonly options?: OminityAuthOptions | undefined }) {
  const { public: publicClient } = useOminityClients();
  const base = (options.basePath ?? "/api/auth").replace(/\/+$/, "");
  const [state, setState] = useState<OminityAuthState | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<OminityActionError | null>(null);
  const mounted = useRef(true);

  // Set on every mount: StrictMode unmounts and remounts once in development.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    setPending((count) => count + 1);
    setError(null);
    try {
      return await action();
    } catch (caught) {
      const failure = toOminitySdkError(caught);
      if (mounted.current) setError(failure);
      throw failure;
    } finally {
      if (mounted.current) setPending((count) => count - 1);
    }
  }, []);

  // The challenge from the last `checkPasskeys`, for the sign-in that usually follows it.
  const keptChallenge = useRef<KeptChallenge | null>(null);

  const startPasskeySignIn = useCallback(async (email: string | undefined): Promise<KeptChallenge> => {
    const kept = keptChallenge.current;
    keptChallenge.current = null;
    if (kept && kept.email === email && Date.parse(kept.expiresAt) - Date.now() > 10_000) return kept;

    const started = await publicClient.auth.passkeyChallenge({ origin: pageOrigin(), ...(email ? { email } : {}) }, { retries: false });
    if (!started.challengeId || !started.publicKey) {
      throw new OminityActionError("There is no passkey for this email on this site.", 404, "NO_PASSKEYS");
    }
    return {
      email,
      challengeId: started.challengeId,
      publicKey: started.publicKey as OminityPasskeyOptionsJSON,
      expiresAt: started.expiresAt ?? "",
    };
  }, [publicClient]);

  const apply = useCallback((next: OminityAuthState) => {
    if (mounted.current) setState(next);
    return next;
  }, []);

  const refresh = useCallback(
    () => requestRoute<OminityAuthState>(`${base}/me`).then(apply, () => apply({ status: "anonymous" })),
    [apply, base],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo<OminityAuthContextValue>(() => ({
    status: state?.status ?? "loading",
    ready: state !== null,
    user: state?.status === "authenticated" ? state.user : null,
    expiresAt: state?.status === "authenticated" ? state.expiresAt : null,
    mfaMethods: state?.status === "mfa_required" ? state.methods : [],
    verification: state?.status === "verification_required"
      ? { email: state.email, expiresAt: state.expiresAt, resendAvailableAt: state.resendAvailableAt }
      : null,
    pending: pending > 0,
    error,
    signIn: (input) => run(() => requestRoute<OminityAuthState>(`${base}/login`, jsonBody(input))).then(apply),
    register: (input) => run(() => requestRoute<OminityAuthState>(`${base}/register`, jsonBody(input))).then(apply),
    resendVerification: (input) => run(async () => {
      await publicClient.auth.resendEmailVerification(
        { email: input.email, ...(input.redirectUrl ? { redirectUrl: input.redirectUrl } : {}) },
        { retries: false },
      );
    }),
    confirmEmailVerification: (input) => run(() => requestRoute<OminityAuthState>(`${base}/email-verification/confirm`, jsonBody(input))).then(apply),
    sendEmailCode: (email, options = {}) => run(async () => {
      const sent: EmailCodeSent = await publicClient.auth.sendEmailCode(
        { email: email.trim(), ...(options.redirectUrl ? { redirectUrl: options.redirectUrl } : {}) },
        { retries: false },
      );
      return { expiresAt: sent.expiresAt, resendAvailableAt: sent.resendAvailableAt };
    }),
    verifyEmailCode: (input) => run(() => requestRoute<OminityAuthState>(`${base}/email-code/verify`, jsonBody(input))).then(apply),
    checkPasskeys: (email) => run(async () => {
      const normalized = email.trim().toLowerCase();
      const started = await publicClient.auth.passkeyChallenge({ origin: pageOrigin(), email: normalized }, { retries: false });
      keptChallenge.current = started.hasPasskeys && started.challengeId && started.publicKey
        ? { email: normalized, challengeId: started.challengeId, publicKey: started.publicKey as OminityPasskeyOptionsJSON, expiresAt: started.expiresAt ?? "" }
        : null;
      return { hasPasskeys: started.hasPasskeys === true };
    }),
    signInWithPasskey: async (input = {}) => {
      const email = input.email?.trim().toLowerCase() || undefined;
      // Autofill waits for the user for as long as the page is open: it doesn't count as pending.
      const start = input.conditional ? await startPasskeySignIn(email) : await run(() => startPasskeySignIn(email));
      const credential = await getPasskeyCredential(start.publicKey, { conditional: input.conditional, signal: input.signal });
      return run(() => requestRoute<OminityAuthState>(`${base}/passkey/verify`, jsonBody({ challengeId: start.challengeId, credential }))).then(apply);
    },
    signOut: () => run(async () => {
      await requestRoute(`${base}/logout`, { method: "POST" });
      apply({ status: "anonymous" });
    }),
    sendMfaCode: (method) => run(async () => {
      await requestRoute(`${base}/mfa/send`, jsonBody({ method }));
    }),
    verifyMfa: (method, code) => run(() => requestRoute<OminityAuthState>(`${base}/mfa/verify`, jsonBody({ method, code }))).then(apply),
    verifyRecoveryCode: (code) => run(() => requestRoute<OminityAuthState>(`${base}/mfa/recovery`, jsonBody({ code }))).then(apply),
    requestPasswordReset: (input) => run(async () => {
      await publicClient.auth.requestPasswordReset({ email: input.email, redirectUrl: input.redirectUrl }, { retries: false });
    }),
    resetPassword: (input) => run(async () => {
      await publicClient.auth.confirmPasswordReset(input, { retries: false });
    }),
    listSocialProviders: () => run(async () => (await publicClient.auth.socialProviders.list()).items.map((provider) => ({
      id: provider.id,
      name: provider.name,
      ...(provider.icon !== undefined ? { icon: provider.icon } : {}),
    }))),
    socialSignInUrl: (providerId, returnTo) => pathWithReturnTo(`${base}/social/${encodeURIComponent(providerId)}/start`, returnTo),
    hostedSignInUrl: (returnTo, hosted = {}) => {
      const path = pathWithReturnTo(`${base}/sign-in`, returnTo);
      return hosted.screen ? `${path}${path.includes("?") ? "&" : "?"}screen=${encodeURIComponent(hosted.screen)}` : path;
    },
    refresh,
    setUser: (user) => setState((current) => current?.status === "authenticated" ? { ...current, user } : current),
  }), [apply, base, error, pending, publicClient, refresh, run, startPasskeySignIn, state]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * The browser session: sign-in (password with MFA, email code, passkey, social, hosted page), sign-up, email
 * verification and password reset. `user` is the Channel API `Account`; the tokens never leave the server.
 */
export function useAuth(): OminityAuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside OminityProvider.");
  return value;
}
