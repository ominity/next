/**
 * Channel API clients for the browser.
 *
 * - The **public client** talks to the Channel API directly with the publishable key: catalogue, CMS, cart, checkout,
 *   payments, forms, tracking and the sign-in calls that answer no tokens.
 * - The **user client** talks to the token-attaching proxy (`/api/ominity/*`), which adds the signed-in user's token
 *   from the session cookie. The browser never holds a user token.
 */

import { ChannelClient, type ChannelClientOptions, type ChannelContextInput } from "@ominity/api-typescript/channel";

import type { OminityPublicConfig } from "../config.js";

export const DEFAULT_OMINITY_PROXY_BASE_PATH = "/api/ominity";
const CHANNEL_PREFIX = "/api/channel/v1/";

export interface OminityBrowserClientOptions extends Omit<ChannelContextInput, "accessToken" | "visitorIp" | "visitorAgent"> {
  /** `{ url, publishableKey }`, e.g. from `getOminityPublicConfig()` on the server. */
  readonly config: OminityPublicConfig;
  /** The storefront OAuth client; only needed for the hosted sign-in URL in the browser. */
  readonly clientId?: string | undefined;
  readonly modules?: ChannelClientOptions["modules"];
  readonly onCartToken?: ChannelClientOptions["onCartToken"];
  readonly fetch?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly retries?: ChannelClientOptions["retries"];
}

export interface OminityBrowserUserClientOptions extends Omit<OminityBrowserClientOptions, "onCartToken"> {
  /** Where the proxy is mounted. Defaults to `/api/ominity`. */
  readonly proxyPath?: string | undefined;
  /** Defaults to the page's origin. */
  readonly origin?: string | undefined;
  readonly onCartToken?: ChannelClientOptions["onCartToken"];
}

function context(options: Omit<ChannelContextInput, "accessToken" | "visitorIp" | "visitorAgent">): ChannelContextInput {
  const out: Record<string, unknown> = {};
  for (const key of ["language", "currency", "customer", "cartToken", "preview"] as const) {
    if (options[key] !== undefined && options[key] !== null && options[key] !== "") out[key] = options[key];
  }
  return out as ChannelContextInput;
}

function common(options: OminityBrowserClientOptions | OminityBrowserUserClientOptions): Partial<ChannelClientOptions> {
  return {
    ...(options.clientId ? { clientId: options.clientId } : {}),
    ...(options.modules ? { modules: options.modules } : {}),
    ...(options.onCartToken ? { onCartToken: options.onCartToken } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.retries !== undefined ? { retries: options.retries } : {}),
  };
}

/** The Channel API with the publishable key, straight from the browser. */
export function createOminityPublicClient(options: OminityBrowserClientOptions): ChannelClient {
  const fetchImpl = options.fetch;
  return new ChannelClient({
    baseUrl: options.config.url,
    key: options.config.publishableKey,
    ...common(options),
    ...(fetchImpl ? { fetcher: (input: RequestInfo | URL, init?: RequestInit) => fetchImpl(input, init) } : {}),
    ...context(options),
  });
}

function pageOrigin(): string {
  return typeof window === "undefined" ? "http://localhost" : window.location.origin;
}

/**
 * The Channel API through the token-attaching proxy, for the signed-in user's calls (`account/…`, customer routes,
 * subscriptions). Paths are the SDK's own: the client's requests to `{origin}/api/channel/v1/…` are sent to
 * `{origin}/api/ominity/…` instead.
 */
export function createOminityUserClient(options: OminityBrowserUserClientOptions): ChannelClient {
  const origin = (options.origin ?? pageOrigin()).replace(/\/+$/, "");
  const proxyPath = (options.proxyPath ?? DEFAULT_OMINITY_PROXY_BASE_PATH).replace(/\/+$/, "");
  const from = `${origin}${CHANNEL_PREFIX}`;
  const to = `${origin}${proxyPath}/`;
  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));

  const fetcher = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (input instanceof Request) {
      const url = input.url.startsWith(from) ? `${to}${input.url.slice(from.length)}` : input.url;
      return fetchImpl(new Request(url, input), { credentials: "same-origin", ...init });
    }
    const raw = String(input);
    const url = raw.startsWith(from) ? `${to}${raw.slice(from.length)}` : raw;
    return fetchImpl(url, { credentials: "same-origin", ...init });
  };

  return new ChannelClient({
    baseUrl: origin,
    key: options.config.publishableKey,
    ...common(options),
    fetcher,
    ...context(options),
  });
}
