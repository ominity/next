/**
 * The token-attaching proxy: `/api/ominity/*` → `{OMINITY_URL}/api/channel/v1/*`, with the signed-in user's access
 * token from the session cookie as `Authorization: Bearer`. The browser's user client (`useOminitySdk`) talks to it;
 * everything public (catalogue, cart, checkout, forms, tracking) goes straight to the Channel API instead.
 *
 * It does not decide what a user may do: the Channel API checks every call (the user's token, `Ominity-Customer`,
 * the customer's permissions). The proxy only keeps the token on the server, refuses cross-site requests and limits
 * the size of request bodies.
 */

import { channelApiBase } from "../../config.js";
import { isCrossSiteRequest } from "../../server/route-utils.js";
import {
  activeSession,
  clearSessionCookieHeader,
  resolveSessionSettings,
  type OminitySessionSettings,
  type ResolvedSessionSettings,
} from "../../auth/server/session-store.js";

export const DEFAULT_OMINITY_PROXY_PATH = "/api/ominity";
export const DEFAULT_OMINITY_PROXY_MAX_BODY_BYTES = 1024 * 1024;

export interface OminityProxyConfig extends OminitySessionSettings {
  /** Where the proxy is mounted. Defaults to `/api/ominity`. */
  readonly basePath?: string | undefined;
  /** The site's public URL, for the same-origin check. Defaults to the request's origin. */
  readonly siteUrl?: string | undefined;
  /** Largest request body accepted, in bytes. Defaults to 1 MiB. */
  readonly maxBodyBytes?: number | undefined;
  /** Per-request timeout towards Ominity, in milliseconds. Defaults to 30 seconds. */
  readonly timeoutMs?: number | undefined;
  readonly fetch?: typeof fetch | undefined;
}

const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "idempotency-key",
  "if-match",
  "if-none-match",
  "ominity-currency",
  "ominity-customer",
  "ominity-cart-token",
  "ominity-preview",
] as const;

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "content-language",
  "etag",
  "idempotency-key",
  "ominity-preview",
  "ominity-query-cost",
  "retry-after",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-execution-id",
  "x-request-id",
  "vary",
] as const;

const SAFE_PATH = /^[A-Za-z0-9._~\-/%@:]+$/;

function problem(status: number, code: string, detail: string): Response {
  return Response.json({ status, code, title: detail, detail, error: detail }, {
    status,
    headers: { "Content-Type": "application/problem+json", "Cache-Control": "no-store" },
  });
}

/** The API path of a proxy URL, or null when it is not a plain relative path. */
export function proxiedApiPath(pathname: string, basePath: string): string | null {
  const base = basePath.replace(/\/+$/, "");
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return null;
  const rest = pathname.slice(base.length).replace(/^\/+/, "");
  if (rest === "" || !SAFE_PATH.test(rest)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }
  const segments = decoded.split("/");
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\\"))) return null;
  return rest;
}

async function readLimitedBody(request: Request, limit: number): Promise<ArrayBuffer | "too_large" | null> {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "DELETE" && !request.body) return null;
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return "too_large";
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

/**
 * Points the API links of an answer at this site (`https://store.test/api/channel/v1/commerce/orders?page=2`), where
 * the user client sends them through the proxy instead of calling Ominity without the token.
 */
export function relativizeApiLinks(body: string, apiBase: string, siteOrigin: string): string {
  const base = `${apiBase.replace(/\/+$/, "")}/`;
  const target = `${siteOrigin.replace(/\/+$/, "")}/api/channel/v1/`;
  const escaped = (value: string) => value.replace(/\//g, "\\/");
  return body.split(`"${base}`).join(`"${target}`).split(`"${escaped(base)}`).join(`"${escaped(target)}`);
}

export function createOminityProxyRouteHandler(config: OminityProxyConfig = {}): (request: Request) => Promise<Response> {
  const basePath = (config.basePath ?? DEFAULT_OMINITY_PROXY_PATH).replace(/\/+$/, "");
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_OMINITY_PROXY_MAX_BODY_BYTES;
  const timeoutMs = config.timeoutMs ?? 30_000;
  const fetchImpl = config.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  let settingsCache: ResolvedSessionSettings | null = null;
  const settings = () => (settingsCache ??= resolveSessionSettings(config));

  return async (request: Request): Promise<Response> => {
    const method = request.method.toUpperCase();
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return problem(405, "method_not_allowed", "Method not allowed.");
    }
    if (isCrossSiteRequest(request, config.siteUrl)) {
      return problem(403, "cross_site_request", "Cross-site requests are not allowed.");
    }

    const url = new URL(request.url);
    const path = proxiedApiPath(url.pathname, basePath);
    if (!path) return problem(404, "not_found", "Not found.");

    const body = await readLimitedBody(request, maxBodyBytes);
    if (body === "too_large") return problem(413, "payload_too_large", "The request body is too large.");

    const s = settings();
    const { session, setCookies } = await activeSession(request, s);
    const apiBase = channelApiBase(s.config.url);
    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    // The publishable key, never the secret key: the secret key reaches `server` routes a browser must not reach.
    headers.set("Ominity-Key", s.config.publishableKey);
    if (session) headers.set("Authorization", `Bearer ${session.accessToken}`);
    headers.set("User-Agent", "ominity-next-proxy");

    let upstream: Response;
    try {
      upstream = await fetchImpl(`${apiBase}/${path}${url.search}`, {
        method,
        headers,
        ...(body ? { body } : {}),
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return problem(timedOut ? 504 : 502, timedOut ? "timeout" : "connection_error", "Ominity could not be reached. Please try again.");
    }

    const responseHeaders = new Headers({ "Cache-Control": "private, no-store" });
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    for (const cookie of setCookies) responseHeaders.append("Set-Cookie", cookie);

    // A token the API no longer accepts: sign out here too (a preview that ended is not about the session).
    if (upstream.status === 401 && session) {
      const contentType = upstream.headers.get("content-type") ?? "";
      const text = await upstream.text();
      const isPreview = contentType.includes("json") && /"code"\s*:\s*"preview\./.test(text);
      if (!isPreview) responseHeaders.append("Set-Cookie", clearSessionCookieHeader(request, s));
      return new Response(text, { status: 401, headers: responseHeaders });
    }

    const contentType = upstream.headers.get("content-type") ?? "";
    if (upstream.status === 204 || upstream.status === 304) {
      return new Response(null, { status: upstream.status, headers: responseHeaders });
    }
    if (contentType.includes("json")) {
      const text = await upstream.text();
      return new Response(relativizeApiLinks(text, apiBase, url.origin), { status: upstream.status, headers: responseHeaders });
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  };
}

/** The proxy on its own: `app/api/ominity/[...path]/route.ts` → `export const { GET, POST, PUT, PATCH, DELETE } = …`. */
export function createOminityProxyRouteHandlers(config: OminityProxyConfig = {}) {
  const handle = createOminityProxyRouteHandler(config);
  return { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle };
}
