/**
 * The auth routes: every flow that ends in tokens runs here, so the tokens go straight into the sealed session cookie
 * and never reach the browser (decision C2). Everything without tokens (sending an email code, a passkey challenge,
 * password reset, resending a verification email, the social provider list) is called from the browser with the
 * publishable key, straight to the Channel API.
 *
 * | Route (below `basePath`) | |
 * | --- | --- |
 * | `GET me` | the session as {@link OminityAuthState}; refreshes the tokens when they are about to expire |
 * | `POST login` | password sign-in; `mfa_required` keeps the MFA token in the sealed flow cookie |
 * | `POST mfa/send`, `POST mfa/verify`, `POST mfa/recovery` | the second step of a password sign-in |
 * | `POST email-code/verify` | sign-in with an emailed code |
 * | `POST passkey/verify` | sign-in with a passkey (challenge from the browser) |
 * | `POST register` | sign-up (`auth/sign-up`): signs in with the password when the channel needs no verification, else `verification_required` |
 * | `POST email-verification/confirm` | the emailed code of a sign-up: confirms the address and signs in |
 * | `POST refresh`, `POST logout` | refresh now; sign out (revokes the tokens) |
 * | `GET social/{provider}/start` | social sign-in: PKCE, then off to the provider |
 * | `GET sign-in` | the hosted sign-in page of the channel: PKCE, then off to Ominity |
 * | `GET callback` | where Ominity sends the visitor back with a code; exchanges it and signs in |
 */

import {
  createPkcePair,
  createState,
  OminityApiError,
  type ChannelClient,
  type MfaChallenge,
  type SignUpInput,
  type TokenResponse,
} from "@ominity/api-typescript/channel";

import { createOminityServerClient } from "../../sdk/server/clients.js";
import { toOminityErrorResponse } from "../../sdk/errors.js";
import { isCrossSiteRequest, type MaybePromise } from "../../server/route-utils.js";
import { safeReturnTo } from "../return-to.js";
import { createOminitySession, type OminitySession, type OminityTokenAnswer } from "../session.js";
import type { OminityAuthState, OminityAuthUser, OminitySocialProvider } from "../types.js";
import type { OminityConfig } from "../../config.js";
import {
  activeSession,
  authFlowCookieHeader,
  clearAuthFlowCookieHeader,
  clearSessionCookieHeader,
  readAuthFlowCookie,
  readSessionCookie,
  resolveSessionSettings,
  sessionCookieHeader,
  type OminityAuthFlow,
  type OminitySessionSettings,
  type ResolvedSessionSettings,
} from "./session-store.js";

type PathOption = string | ((request: Request) => MaybePromise<string>);

export interface OminityAuthRouteConfig extends OminitySessionSettings {
  /** The site's public URL; the origin of redirect URIs and of the same-origin check. Defaults to the request's. */
  readonly siteUrl?: string | undefined;
  /** Where these routes are mounted. Defaults to `/api/auth`. */
  readonly basePath?: string | undefined;
  /** Where a redirect sign-in (social, hosted) lands without a `returnTo`. Defaults to `/`. */
  readonly afterSignInPath?: PathOption | undefined;
  /** Where a failed redirect sign-in lands, with `?authError=<code>`. Defaults to `/`. */
  readonly signInPath?: PathOption | undefined;
  /** Where a redirect sign-in that still needs MFA lands. Defaults to `signInPath`. */
  readonly mfaPath?: PathOption | undefined;
  /** OAuth scope to ask for, if the storefront client needs one. */
  readonly scope?: string | undefined;
  /** The channel of the hosted sign-in page (its numeric id). Defaults to the key's channel (`GET channel`). */
  readonly hostedSignInChannel?: string | number | undefined;
}

type Handler = (request: Request, segments: ReadonlyArray<string>) => Promise<Response>;

const NO_STORE = { "Cache-Control": "no-store" } as const;

function json(body: unknown, setCookies: ReadonlyArray<string> = [], status = 200): Response {
  const response = Response.json(body, { status, headers: NO_STORE });
  for (const cookie of setCookies) response.headers.append("Set-Cookie", cookie);
  return response;
}

function redirect(location: string, setCookies: ReadonlyArray<string> = []): Response {
  const response = new Response(null, { status: 303, headers: { Location: location, ...NO_STORE } });
  for (const cookie of setCookies) response.headers.append("Set-Cookie", cookie);
  return response;
}

function routeError(status: number, code: string, error: string): Response {
  return json({ error, code }, [], status);
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = await request.json();
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function text(value: unknown, max = 2048): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
}

function siteOrigin(config: OminityAuthRouteConfig, request: Request): string {
  if (config.siteUrl) return new URL(config.siteUrl).origin;
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host");
  const protocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? url.protocol.replace(/:$/, "");
  return host ? `${protocol}://${host}` : url.origin;
}

async function resolvePath(option: PathOption | undefined, request: Request, fallback: string): Promise<string> {
  const value = typeof option === "function" ? await option(request) : option;
  return safeReturnTo(value, fallback);
}

function withQuery(path: string, params: Record<string, string>): string {
  const [base = "/", hash] = path.split("#", 2);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${new URLSearchParams(params).toString()}${hash ? `#${hash}` : ""}`;
}

function isMfaRequired(error: unknown): error is OminityApiError & { mfa: MfaChallenge } {
  return error instanceof OminityApiError && error.code === "mfa_required" && Boolean(error.mfa?.mfaToken);
}

function tokensOf(value: unknown): OminityTokenAnswer | null {
  const record = value as Partial<TokenResponse> | null;
  return typeof record === "object" && record !== null && typeof record.access_token === "string" && record.access_token.length > 0
    ? record as OminityTokenAnswer
    : null;
}

/** Creates the auth route handler; `segments` are the path parts below `basePath` (`["mfa", "verify"]`). */
export function createOminityAuthRouteHandler(config: OminityAuthRouteConfig = {}): Handler {
  let settingsCache: ResolvedSessionSettings | null = null;
  const settings = (): ResolvedSessionSettings => (settingsCache ??= resolveSessionSettings(config));
  const basePath = (config.basePath ?? "/api/auth").replace(/\/+$/, "");
  let hostedChannel: Promise<string> | null = null;

  const client = (request: Request, accessToken?: string): ChannelClient => createOminityServerClient({
    config: settings().config,
    request,
    ...(accessToken ? { accessToken } : {}),
  });

  const scope = config.scope ? { scope: config.scope } : {};

  /** Signs in with fresh tokens: session cookie, flow cookie cleared, the user loaded. */
  async function signedIn(request: Request, tokens: OminityTokenAnswer, extraCookies: ReadonlyArray<string> = []): Promise<{ state: OminityAuthState; cookies: string[] }> {
    const s = settings();
    let session: OminitySession = createOminitySession(tokens);
    const user = await client(request, session.accessToken).account.get();
    session = { ...session, userId: user.id };
    return {
      state: { status: "authenticated", user: user as OminityAuthUser, expiresAt: new Date(session.expiresAt).toISOString() },
      cookies: [...extraCookies, await sessionCookieHeader(request, s, session), clearAuthFlowCookieHeader(request, s)],
    };
  }

  /** The answer to a token request: signed in, or the MFA step kept in the flow cookie. */
  async function tokenOutcome(request: Request, attempt: () => Promise<TokenResponse>, email?: string): Promise<Response> {
    try {
      const tokens = tokensOf(await attempt());
      if (!tokens) return routeError(502, "invalid_response", "Ominity did not answer a token.");
      const { state, cookies } = await signedIn(request, tokens);
      return json(state, cookies);
    } catch (error) {
      if (isMfaRequired(error)) {
        const flow: OminityAuthFlow = { kind: "mfa", mfaToken: error.mfa.mfaToken, methods: error.mfa.methods, ...(email ? { email } : {}) };
        return json(
          { status: "mfa_required", methods: error.mfa.methods, ...(email ? { email } : {}) } satisfies OminityAuthState,
          [await authFlowCookieHeader(request, settings(), flow)],
        );
      }
      return toOminityErrorResponse(error);
    }
  }

  async function me(request: Request): Promise<Response> {
    const s = settings();
    const { session, setCookies } = await activeSession(request, s);
    if (!session) {
      const flow = await readAuthFlowCookie(request, s);
      if (flow?.kind === "mfa") {
        return json({ status: "mfa_required", methods: flow.methods, ...(flow.email ? { email: flow.email } : {}) } satisfies OminityAuthState, setCookies);
      }
      if (flow?.kind === "verification") {
        return json({ status: "verification_required", email: flow.email, expiresAt: flow.expiresAt, resendAvailableAt: flow.resendAvailableAt } satisfies OminityAuthState, setCookies);
      }
      return json({ status: "anonymous" } satisfies OminityAuthState, setCookies);
    }
    try {
      const user = await client(request, session.accessToken).account.get();
      return json({ status: "authenticated", user: user as OminityAuthUser, expiresAt: new Date(session.expiresAt).toISOString() } satisfies OminityAuthState, setCookies);
    } catch (error) {
      if (error instanceof OminityApiError && error.status === 401) {
        return json({ status: "anonymous" } satisfies OminityAuthState, [clearSessionCookieHeader(request, s)]);
      }
      return toOminityErrorResponse(error, setCookies.length > 0 ? setCookies.map((cookie) => ["Set-Cookie", cookie] as [string, string]) : undefined);
    }
  }

  async function mfaFlow(request: Request): Promise<Extract<OminityAuthFlow, { kind: "mfa" }> | null> {
    const flow = await readAuthFlowCookie(request, settings());
    return flow?.kind === "mfa" ? flow : null;
  }

  async function startRedirect(request: Request, source: "hosted" | "social", provider?: string): Promise<Response> {
    const s = settings();
    const url = new URL(request.url);
    const failurePath = await resolvePath(config.signInPath, request, "/");
    const returnTo = safeReturnTo(url.searchParams.get("returnTo"), await resolvePath(config.afterSignInPath, request, "/"));
    const redirectUri = `${siteOrigin(config, request)}${basePath}/callback`;
    const { codeVerifier, codeChallenge } = await createPkcePair();
    const state = createState();
    const flowCookie = await authFlowCookieHeader(request, s, { kind: "pkce", codeVerifier, state, redirectUri, returnTo, source });

    try {
      const ominity = client(request);
      let location: string;
      if (source === "social") {
        const answer = await ominity.auth.socialProviders.authorize(provider as string, { redirectUri, codeChallenge, state });
        location = answer.url;
      } else {
        hostedChannel ??= config.hostedSignInChannel !== undefined
          ? Promise.resolve(String(config.hostedSignInChannel))
          : ominity.channel.get().then((channel) => String(channel.id)).catch((error: unknown) => {
            hostedChannel = null;
            throw error;
          });
        const screen = text(url.searchParams.get("screen"), 32);
        location = ominity.auth.authorizeUrl({
          channel: await hostedChannel,
          redirectUri,
          codeChallenge,
          state,
          ...scope,
          ...(screen ? { params: { screen } } : {}),
        });
      }
      return redirect(location, [flowCookie]);
    } catch (error) {
      const code = error instanceof OminityApiError ? error.code : "sign_in_unavailable";
      return redirect(withQuery(failurePath, { authError: code }));
    }
  }

  async function callback(request: Request): Promise<Response> {
    const s = settings();
    const url = new URL(request.url);
    const failurePath = await resolvePath(config.signInPath, request, "/");
    const flow = await readAuthFlowCookie(request, s);
    const clearFlow = clearAuthFlowCookieHeader(request, s);
    const fail = (code: string) => redirect(withQuery(failurePath, { authError: code }), [clearFlow]);

    if (flow?.kind !== "pkce") return fail("sign_in_expired");
    const error = url.searchParams.get("error");
    if (error) return fail(error === "access_denied" ? "sign_in_cancelled" : error);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state || state !== flow.state) return fail("invalid_state");

    try {
      const tokens = tokensOf(await client(request).auth.exchangeAuthorizationCode(
        { code, redirectUri: flow.redirectUri, codeVerifier: flow.codeVerifier },
        { retries: false },
      ));
      if (!tokens) return fail("invalid_response");
      const { cookies } = await signedIn(request, tokens);
      return redirect(flow.returnTo, cookies);
    } catch (caught) {
      if (isMfaRequired(caught)) {
        const mfaPath = await resolvePath(config.mfaPath ?? config.signInPath, request, "/");
        return redirect(withQuery(mfaPath, { returnTo: flow.returnTo }), [
          await authFlowCookieHeader(request, s, { kind: "mfa", mfaToken: caught.mfa.mfaToken, methods: caught.mfa.methods }),
        ]);
      }
      return fail(caught instanceof OminityApiError ? caught.code : "sign_in_failed");
    }
  }

  async function post(request: Request, route: string): Promise<Response> {
    const s = settings();
    const body = route === "logout" || route === "refresh" ? {} : await readJson(request);
    if (!body) return routeError(400, "invalid_json", "The request body must be a JSON object.");
    const noRetry = { retries: false } as const;

    switch (route) {
      case "login": {
        const email = text(body.email, 320);
        const password = typeof body.password === "string" && body.password.length > 0 ? body.password : undefined;
        if (!email || !password) return routeError(422, "validation_failed", "Enter your email address and password.");
        return tokenOutcome(request, () => client(request).auth.signInWithPassword({ email, password, ...scope }, noRetry), email.toLowerCase());
      }
      case "mfa/send": {
        const flow = await mfaFlow(request);
        const method = text(body.method, 64);
        if (!flow) return routeError(401, "mfa_expired", "The sign-in has expired. Please sign in again.");
        if (!method) return routeError(422, "validation_failed", "Choose a method.");
        try {
          await client(request).auth.sendMfaCode({ mfaToken: flow.mfaToken, method }, noRetry);
          return json({ sent: true });
        } catch (error) {
          return toOminityErrorResponse(error);
        }
      }
      case "mfa/verify":
      case "mfa/recovery": {
        const flow = await mfaFlow(request);
        if (!flow) return routeError(401, "mfa_expired", "The sign-in has expired. Please sign in again.");
        const method = route === "mfa/recovery" ? "recovery_code" : text(body.method, 64);
        const code = text(body.code, 128);
        if (!method || !code) return routeError(422, "validation_failed", "Enter the code.");
        return tokenOutcome(request, () => client(request).auth.completeMfa({ mfaToken: flow.mfaToken, method, code, ...scope }, noRetry), flow.email);
      }
      case "email-code/verify": {
        const email = text(body.email, 320);
        const code = text(body.code, 32);
        if (!email || !code) return routeError(422, "validation_failed", "Enter your email address and the code.");
        return tokenOutcome(request, () => client(request).auth.signInWithEmailCode({ email, code, ...scope }, noRetry), email.toLowerCase());
      }
      case "passkey/verify": {
        const challengeId = text(body.challengeId, 256);
        const credential = typeof body.credential === "object" && body.credential !== null
          ? body.credential as Record<string, unknown>
          : text(body.credential, 16_384);
        if (!challengeId || !credential) return routeError(422, "validation_failed", "The passkey answer is missing.");
        return tokenOutcome(request, () => client(request).auth.signInWithPasskey({ challengeId, credential, ...scope }, noRetry));
      }
      case "register": {
        const email = text(body.email, 320);
        if (!email) return routeError(422, "validation_failed", "Enter your email address.");
        const password = typeof body.password === "string" && body.password !== "" ? body.password : undefined;
        const input: SignUpInput = { email, ...(password ? { password } : {}) };
        for (const key of ["firstName", "lastName", "language", "phone"] as const) {
          const value = text(body[key], 255);
          if (value !== undefined) input[key] = value;
        }
        if (Array.isArray(body.marketingTopics)) {
          input.marketingTopics = body.marketingTopics.filter((topic): topic is string | number => typeof topic === "string" || typeof topic === "number").slice(0, 50);
        }
        const consentText = text(body.consentText, 5000);
        if (consentText) input.consentText = consentText;
        const redirectUrl = text(body.redirectUrl, 2048);
        if (redirectUrl) input.redirectUrl = redirectUrl;
        const verificationRequired = async (): Promise<Response> => {
          const flow: OminityAuthFlow = { kind: "verification", email: email.toLowerCase(), expiresAt: null, resendAvailableAt: null };
          return json(
            { status: "verification_required", email: flow.email, expiresAt: flow.expiresAt, resendAvailableAt: flow.resendAvailableAt } satisfies OminityAuthState,
            [await authFlowCookieHeader(request, s, flow)],
            201,
          );
        };
        try {
          // Always 202 { emailVerification }, also for an address that has an account (it gets a sign-in code).
          const answer = await client(request).auth.signUp(input, noRetry);
          if (answer.emailVerification || !password) return await verificationRequired();
        } catch (error) {
          return toOminityErrorResponse(error);
        }
        // No verification: the new account signs in with its password. An address that already had an account was
        // emailed a sign-in code instead, so a refused password leads to the code step (no hint that it exists).
        try {
          const tokens = tokensOf(await client(request).auth.signInWithPassword({ email, password, ...scope }, noRetry));
          if (!tokens) return routeError(502, "invalid_response", "Ominity did not answer a token.");
          const { state, cookies } = await signedIn(request, tokens);
          return json(state, cookies, 201);
        } catch (error) {
          if (isMfaRequired(error)) {
            const flow: OminityAuthFlow = { kind: "mfa", mfaToken: error.mfa.mfaToken, methods: error.mfa.methods, email: email.toLowerCase() };
            return json({ status: "mfa_required", methods: error.mfa.methods, email: flow.email } satisfies OminityAuthState, [await authFlowCookieHeader(request, s, flow)]);
          }
          if (error instanceof OminityApiError && (error.code === "invalid_grant" || error.code === "email_not_verified")) {
            return verificationRequired();
          }
          return toOminityErrorResponse(error);
        }
      }
      case "email-verification/confirm": {
        // The code of a sign-up's email confirms the address and signs in (`grant_type=email_code`).
        const flow = await readAuthFlowCookie(request, s);
        const email = text(body.email, 320) ?? (flow?.kind === "verification" ? flow.email : undefined);
        const code = text(body.code, 32);
        if (!email || !code) return routeError(422, "validation_failed", "Enter your email address and the code.");
        return tokenOutcome(request, () => client(request).auth.signInWithEmailCode({ email, code, ...scope }, noRetry), email.toLowerCase());
      }
      case "refresh": {
        const { session, setCookies } = await activeSession(request, s);
        if (!session) return json({ status: "anonymous" } satisfies OminityAuthState, setCookies);
        return me(request);
      }
      case "logout": {
        const session = await readSessionCookie(request, s);
        if (session) {
          // Revoke at Ominity; the cookie goes either way.
          await client(request, session.accessToken).auth.signOut(noRetry).catch(() => undefined);
        }
        return json({ status: "anonymous" } satisfies OminityAuthState, [clearSessionCookieHeader(request, s), clearAuthFlowCookieHeader(request, s)]);
      }
      default:
        return routeError(404, "not_found", "Not found.");
    }
  }

  return async (request: Request, segments: ReadonlyArray<string>): Promise<Response> => {
    const route = segments.join("/");
    const method = request.method.toUpperCase();
    try {
      if (method === "GET") {
        if (route === "me" || route === "session") return await me(request);
        if (route === "sign-in") return await startRedirect(request, "hosted");
        if (route === "callback") return await callback(request);
        if (segments.length === 3 && segments[0] === "social" && segments[2] === "start" && segments[1]) {
          return await startRedirect(request, "social", segments[1]);
        }
        return routeError(404, "not_found", "Not found.");
      }
      if (method === "POST") {
        if (isCrossSiteRequest(request, config.siteUrl)) return routeError(403, "cross_site_request", "Cross-site requests are not allowed.");
        return await post(request, route);
      }
      return routeError(405, "method_not_allowed", "Method not allowed.");
    } catch (error) {
      return toOminityErrorResponse(error);
    }
  };
}

/** The auth routes on their own: `app/api/auth/[...path]/route.ts` → `export const { GET, POST } = …`. */
export function createOminityAuthRouteHandlers(config: OminityAuthRouteConfig = {}): {
  readonly GET: (request: Request) => Promise<Response>;
  readonly POST: (request: Request) => Promise<Response>;
} {
  const handle = createOminityAuthRouteHandler(config);
  const basePath = (config.basePath ?? "/api/auth").replace(/\/+$/, "");
  const segments = (request: Request) => {
    const path = new URL(request.url).pathname;
    const rest = path.startsWith(`${basePath}/`) ? path.slice(basePath.length + 1) : path.replace(/^\/+/, "");
    return rest.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  };
  return {
    GET: (request) => handle(request, segments(request)),
    POST: (request) => handle(request, segments(request)),
  };
}

/**
 * For the sign-in, sign-up, code entry and MFA pages (server components): a visitor who is already signed in goes to
 * `returnTo` (when it is a safe path on this site outside `authPathPrefix`), else `home`. An expired session still
 * shows the page.
 */
export async function redirectIfOminitySignedIn(
  options: OminitySessionSettings & {
    readonly returnTo?: string | null | undefined;
    /** Default `/`. */
    readonly home?: string | undefined;
    /** Return paths under this prefix go `home` instead (they are the auth pages themselves). Default `/auth/`. */
    readonly authPathPrefix?: string | undefined;
  } = {},
): Promise<void> {
  const { getOminitySession } = await import("./session-store.js");
  if (!(await getOminitySession(options))) return;
  const home = options.home ?? "/";
  const target = safeReturnTo(options.returnTo, home);
  const { redirect: nextRedirect } = await import("next/navigation");
  nextRedirect(target.startsWith(options.authPathPrefix ?? "/auth/") ? home : target);
}

/**
 * The channel's social sign-in providers, read on the server so sign-in pages can show them in the first paint.
 * Throws when Ominity can't be reached; cache it yourself and fall back to `[]`.
 */
export async function listOminitySocialProviders(
  options: { readonly config?: OminityConfig | undefined; readonly language?: string | undefined } = {},
): Promise<ReadonlyArray<OminitySocialProvider>> {
  const page = await createOminityServerClient({
    ...(options.config ? { config: options.config } : {}),
    ...(options.language ? { language: options.language } : {}),
  }).auth.socialProviders.list();
  return page.items.map((provider) => ({ id: provider.id, provider: provider.provider, name: provider.name, icon: provider.icon ?? null }));
}
