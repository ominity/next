/**
 * Channel API clients for server code (route handlers, server components, server actions).
 *
 * With `OMINITY_SECRET_KEY` the server client uses the secret key and forwards the visitor's IP and browser
 * (`Ominity-Visitor-IP` / `-Agent`), so rate limits, captchas and sign-in limits apply to the visitor instead of your
 * server. Without it, the publishable key is used: fine for public reads, but every visitor then shares your server's
 * rate limit.
 */

import { ChannelClient, type ChannelClientOptions, type ChannelContextInput, type HTTPClient } from "@ominity/api-typescript/channel";

import { readOminityConfig, type OminityConfig } from "../../config.js";
import { resolveRequestClientIp } from "../../server/client-ip.js";

export interface OminityServerClientOptions extends ChannelContextInput {
  /** Defaults to {@link readOminityConfig} (the `OMINITY_*` environment variables). */
  readonly config?: OminityConfig | undefined;
  /** The incoming request: its visitor IP and user agent are forwarded (with the secret key). */
  readonly request?: Request | undefined;
  /** Use the publishable key even when a secret key is configured. */
  readonly publishable?: boolean | undefined;
  readonly httpClient?: HTTPClient | undefined;
  readonly modules?: ChannelClientOptions["modules"];
  readonly timeoutMs?: number | undefined;
  readonly retries?: ChannelClientOptions["retries"];
}

/** The visitor's IP and user agent of a request, for `Ominity-Visitor-IP` / `-Agent`. */
export function visitorContextFromRequest(request: Request): Pick<ChannelContextInput, "visitorIp" | "visitorAgent"> {
  const ip = resolveRequestClientIp(request);
  const agent = request.headers.get("user-agent")?.trim();
  return {
    ...(ip ? { visitorIp: ip } : {}),
    ...(agent ? { visitorAgent: agent } : {}),
  };
}

const baseClients = new Map<string, ChannelClient>();

function baseClient(config: OminityConfig, key: string, options: OminityServerClientOptions): ChannelClient {
  const cacheable = !options.httpClient && !options.modules && options.timeoutMs === undefined && options.retries === undefined;
  const cacheKey = `${config.url}|${key}|${config.storefrontClientId ?? ""}`;
  if (cacheable) {
    const cached = baseClients.get(cacheKey);
    if (cached) return cached;
  }
  const client = new ChannelClient({
    baseUrl: config.url,
    key,
    ...(config.storefrontClientId ? { clientId: config.storefrontClientId } : {}),
    ...(options.httpClient ? { httpClient: options.httpClient } : {}),
    ...(options.modules ? { modules: options.modules } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.retries !== undefined ? { retries: options.retries } : {}),
    userAgent: "ominity-next",
  });
  if (cacheable) {
    // Bounded: one entry per installation and key; a process normally has one or two.
    if (baseClients.size > 16) baseClients.clear();
    baseClients.set(cacheKey, client);
  }
  return client;
}

/**
 * A Channel API client for one server request. The base client (key, installation) is shared; the context (language,
 * currency, user token, customer, preview, visitor) is per call, so nothing leaks between visitors.
 *
 * ```ts
 * const ominity = createOminityServerClient({ request, language: "nl" });
 * const products = await ominity.commerce.products.list({ include: "offers" });
 * ```
 */
export function createOminityServerClient(options: OminityServerClientOptions = {}): ChannelClient {
  const config = options.config ?? readOminityConfig();
  const useSecret = Boolean(config.secretKey) && options.publishable !== true;
  const key = useSecret ? (config.secretKey as string) : config.publishableKey;
  const context: ChannelContextInput = {
    ...(options.request && useSecret ? visitorContextFromRequest(options.request) : {}),
    ...pickContext(options),
  };
  return baseClient(config, key, options).withContext(context);
}

function pickContext(options: ChannelContextInput): ChannelContextInput {
  const context: Record<string, unknown> = {};
  for (const key of ["accessToken", "language", "currency", "customer", "cartToken", "preview", "visitorIp", "visitorAgent"] as const) {
    if (options[key] !== undefined) context[key] = options[key];
  }
  return context as ChannelContextInput;
}

/** Forgets the shared base clients (tests, configuration reloads). */
export function resetOminityServerClients(): void {
  baseClients.clear();
}
