/**
 * Reading, refreshing and writing the session cookie on the server.
 */

import { OminityApiError, type ChannelClient } from "@ominity/api-typescript/channel";

import { OminityNextConfigurationError, readOminityConfig, type OminityConfig } from "../../config.js";
import type { OminityMfaMethodOption } from "../types.js";
import { isSecureRequest, readRequestCookie, serializeCookie } from "../../server/cookies.js";
import { createOminityServerClient } from "../../sdk/server/clients.js";
import {
  createOminitySession,
  isOminitySessionExpired,
  sealOminitySession,
  sealOminityValue,
  unsealOminitySession,
  unsealOminityValue,
  type OminitySession,
  type OminityTokenAnswer,
} from "../session.js";

export const DEFAULT_OMINITY_SESSION_COOKIE = "ominity_session";
export const DEFAULT_OMINITY_AUTH_FLOW_COOKIE = "ominity_auth_flow";
export const DEFAULT_OMINITY_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const AUTH_FLOW_MAX_AGE_SECONDS = 60 * 10;
/** Refresh this long before the access token expires. */
const REFRESH_SKEW_MS = 60_000;
const DEV_SESSION_SECRET = "development-only-ominity-session-secret-do-not-use";

export interface OminitySessionSettings {
  readonly config?: OminityConfig | undefined;
  /** Defaults to `ominity_session`. */
  readonly cookieName?: string | undefined;
  /** The cookie of a sign-in in progress (MFA step, PKCE redirect). Defaults to `ominity_auth_flow`. */
  readonly flowCookieName?: string | undefined;
  /** Lifetime of the session cookie; the refresh token's lifetime is the real limit. Defaults to 30 days. */
  readonly maxAgeSeconds?: number | undefined;
  /** `process.env.NODE_ENV`; outside production a missing secret falls back to a development secret. */
  readonly nodeEnv?: string | undefined;
}

export interface ResolvedSessionSettings {
  readonly config: OminityConfig;
  readonly cookieName: string;
  readonly flowCookieName: string;
  readonly maxAgeSeconds: number;
  readonly secret: string;
}

/** A sign-in in progress, kept in the sealed flow cookie for 10 minutes. */
export type OminityAuthFlow =
  | {
    readonly kind: "mfa";
    readonly mfaToken: string;
    readonly methods: ReadonlyArray<OminityMfaMethodOption>;
    readonly email?: string | undefined;
  }
  | {
    readonly kind: "pkce";
    readonly codeVerifier: string;
    readonly state: string;
    readonly redirectUri: string;
    readonly returnTo: string;
    readonly source: "hosted" | "social";
  }
  | {
    readonly kind: "verification";
    readonly email: string;
    readonly expiresAt: string | null;
    readonly resendAvailableAt: string | null;
  };

let warnedAboutDevSecret = false;

export function resolveSessionSettings(settings: OminitySessionSettings = {}): ResolvedSessionSettings {
  const config = settings.config ?? readOminityConfig();
  let secret = config.sessionSecret;
  if (!secret) {
    const nodeEnv = settings.nodeEnv ?? (typeof process === "object" ? process.env.NODE_ENV : undefined);
    if (nodeEnv === "production") {
      throw new OminityNextConfigurationError("OMINITY_SESSION_SECRET is not set: it encrypts the session cookie (32+ characters).");
    }
    if (!warnedAboutDevSecret) {
      warnedAboutDevSecret = true;
      console.warn("[ominity] OMINITY_SESSION_SECRET is not set; using a development secret. Set it before going live.");
    }
    secret = DEV_SESSION_SECRET;
  }
  return {
    config,
    cookieName: settings.cookieName ?? DEFAULT_OMINITY_SESSION_COOKIE,
    flowCookieName: settings.flowCookieName ?? DEFAULT_OMINITY_AUTH_FLOW_COOKIE,
    maxAgeSeconds: settings.maxAgeSeconds ?? DEFAULT_OMINITY_SESSION_MAX_AGE_SECONDS,
    secret,
  };
}

export async function readSessionCookie(request: Request, settings: ResolvedSessionSettings): Promise<OminitySession | null> {
  return unsealOminitySession(readRequestCookie(request, settings.cookieName), settings.secret);
}

export async function readAuthFlowCookie(request: Request, settings: ResolvedSessionSettings): Promise<OminityAuthFlow | null> {
  return unsealOminityValue<OminityAuthFlow>(readRequestCookie(request, settings.flowCookieName), settings.secret);
}

export async function sessionCookieHeader(request: Request, settings: ResolvedSessionSettings, session: OminitySession): Promise<string> {
  return serializeCookie(settings.cookieName, await sealOminitySession(session, settings.secret), {
    maxAgeSeconds: settings.maxAgeSeconds,
    secure: isSecureRequest(request),
  });
}

export function clearSessionCookieHeader(request: Request, settings: ResolvedSessionSettings): string {
  return serializeCookie(settings.cookieName, "", { maxAgeSeconds: 0, secure: isSecureRequest(request) });
}

export async function authFlowCookieHeader(request: Request, settings: ResolvedSessionSettings, flow: OminityAuthFlow): Promise<string> {
  return serializeCookie(settings.flowCookieName, await sealOminityValue(flow, settings.secret), {
    maxAgeSeconds: AUTH_FLOW_MAX_AGE_SECONDS,
    secure: isSecureRequest(request),
  });
}

export function clearAuthFlowCookieHeader(request: Request, settings: ResolvedSessionSettings): string {
  return serializeCookie(settings.flowCookieName, "", { maxAgeSeconds: 0, secure: isSecureRequest(request) });
}

/**
 * Refreshes of the same refresh token share one call: refresh tokens rotate, so a second refresh with the old one
 * would fail and sign the user out. The result is kept briefly for requests that still carry the old cookie.
 */
const refreshes = new Map<string, { readonly promise: Promise<OminitySession | null>; readonly at: number }>();
const REFRESH_REUSE_MS = 30_000;

function pruneRefreshes(now: number): void {
  for (const [token, entry] of refreshes) {
    if (now - entry.at > REFRESH_REUSE_MS) refreshes.delete(token);
  }
  // Bounded even under a burst of distinct sessions.
  while (refreshes.size > 500) {
    const first = refreshes.keys().next().value;
    if (first === undefined) break;
    refreshes.delete(first);
  }
}

export function refreshOminitySession(
  session: OminitySession,
  client: ChannelClient,
): Promise<OminitySession | null> {
  const refreshToken = session.refreshToken;
  if (!refreshToken) return Promise.resolve(null);
  const now = Date.now();
  pruneRefreshes(now);
  const existing = refreshes.get(refreshToken);
  if (existing) return existing.promise;

  const promise = client.auth.refreshToken({ refreshToken }, { retries: false })
    .then((tokens) => createOminitySession(tokens as OminityTokenAnswer, session))
    .catch((error: unknown) => {
      if (error instanceof OminityApiError && error.status > 0 && error.status < 500) return null;
      refreshes.delete(refreshToken);
      throw error;
    });
  refreshes.set(refreshToken, { promise, at: now });
  return promise;
}

export interface ActiveSession {
  /** The session to use, refreshed when it was about to expire; null when signed out. */
  readonly session: OminitySession | null;
  /** `Set-Cookie` values to send back (a refreshed or cleared session). */
  readonly setCookies: ReadonlyArray<string>;
}

/** The request's session, refreshed when the access token expires within a minute. */
export async function activeSession(request: Request, settings: ResolvedSessionSettings): Promise<ActiveSession> {
  const session = await readSessionCookie(request, settings);
  if (!session) {
    return { session: null, setCookies: readRequestCookie(request, settings.cookieName) ? [clearSessionCookieHeader(request, settings)] : [] };
  }
  if (!isOminitySessionExpired(session, REFRESH_SKEW_MS)) return { session, setCookies: [] };

  const client = createOminityServerClient({ config: settings.config, request });
  let refreshed: OminitySession | null = null;
  try {
    refreshed = await refreshOminitySession(session, client);
  } catch {
    // Ominity could not be reached: keep the old session while its token is still valid.
    return isOminitySessionExpired(session) ? { session: null, setCookies: [] } : { session, setCookies: [] };
  }
  if (!refreshed) return { session: null, setCookies: [clearSessionCookieHeader(request, settings)] };
  return { session: refreshed, setCookies: [await sessionCookieHeader(request, settings, refreshed)] };
}

/**
 * The signed-in session in a server component or server action (`next/headers` cookies). It is not refreshed here
 * (server components cannot set cookies): an expired session reads as signed out until the browser's next call to
 * the auth or proxy routes refreshes it.
 */
export async function getOminitySession(settings: OminitySessionSettings = {}): Promise<OminitySession | null> {
  const resolved = resolveSessionSettings(settings);
  const { cookies } = await import("next/headers");
  const store = await cookies();
  const session = await unsealOminitySession(store.get(resolved.cookieName)?.value, resolved.secret);
  return session && !isOminitySessionExpired(session) ? session : null;
}

/**
 * A Channel API client with the signed-in user's token, for server components and server actions; null when nobody is
 * signed in. Pass `customer` for customer routes (`Ominity-Customer`).
 *
 * ```ts
 * const ominity = await getOminityUserClient({ customer: 7 });
 * const orders = ominity ? await ominity.commerce.customers.orders(7) : null;
 * ```
 */
export async function getOminityUserClient(
  options: OminitySessionSettings & { readonly customer?: string | number | undefined; readonly language?: string | undefined } = {},
): Promise<ChannelClient | null> {
  const session = await getOminitySession(options);
  if (!session) return null;
  return createOminityServerClient({
    ...(options.config ? { config: options.config } : {}),
    accessToken: session.accessToken,
    ...(options.customer !== undefined ? { customer: options.customer } : {}),
    ...(options.language ? { language: options.language } : {}),
  });
}
