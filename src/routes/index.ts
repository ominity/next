import { createOminityAuthRouteHandler, type OminityAuthRouteConfig } from "../auth/server/route-handlers.js";
import { createOminityDebugRouteHandlers } from "../debug/route.js";
import { createOminityDraftRouteHandlers, type OminityDraftRouteOptions } from "../next/draft-mode.js";
import { createOminityProxyRouteHandler, type OminityProxyConfig } from "../sdk/server/proxy.js";
import type { OminityConfig } from "../config.js";

const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;

export type OminityRouteMethod = typeof METHODS[number];
type Handler = (request: Request) => Promise<Response>;

/**
 * Everything the package needs on the server, mounted once. The browser calls the Channel API directly for public
 * reads, the cart, checkout, forms and tracking; only the user's tokens need the server:
 *
 * | Path (below `basePath`) | Feature |
 * |---|---|
 * | `auth/*` | sign-in flows that end in tokens, the session, sign-out ({@link createOminityAuthRouteHandler}) |
 * | `ominity/*` | the token-attaching proxy to `/api/channel/v1/*` |
 * | `draft` | storefront previews (`?ominityPreview=prv_…`) |
 * | `dev-tool/requests` | the Ominity Dev Tool |
 *
 * Set a feature to `false` to switch it off; its paths then answer 404.
 */
export interface OminityRouteHandlersConfig {
  /** Where the catch-all route is mounted. Defaults to `/api`, matching the package's client defaults. */
  readonly basePath?: string | undefined;
  /** Defaults to the `OMINITY_*` environment variables. */
  readonly config?: OminityConfig | undefined;
  /** The site's public URL (same-origin checks, redirect URIs). Defaults to the request's origin. */
  readonly siteUrl?: string | undefined;
  readonly auth?: false | Omit<OminityAuthRouteConfig, "basePath" | "config" | "siteUrl"> | undefined;
  readonly proxy?: false | Pick<OminityProxyConfig, "maxBodyBytes" | "timeoutMs"> | undefined;
  readonly draft?: false | Omit<OminityDraftRouteOptions, "config"> | undefined;
  readonly devTool?: boolean | undefined;
}

export type OminityRouteHandlers = Readonly<Record<OminityRouteMethod, Handler>>;

function normalizedBasePath(value: string | undefined): string {
  const path = (value ?? "/api").trim();
  if (!path.startsWith("/")) {
    throw new TypeError("Ominity route basePath must start with a slash.");
  }
  return path.length > 1 ? path.replace(/\/+$/, "") : "";
}

function json(status: number, error: string, code: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error, code }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/**
 * One App Router catch-all for every package route:
 *
 * ```ts
 * // app/api/[...ominity]/route.ts
 * export const { GET, POST, PATCH, PUT, DELETE } = createOminityRouteHandlers();
 * ```
 */
export function createOminityRouteHandlers(config: OminityRouteHandlersConfig = {}): OminityRouteHandlers {
  const basePath = normalizedBasePath(config.basePath);
  const shared = {
    ...(config.config ? { config: config.config } : {}),
    ...(config.siteUrl ? { siteUrl: config.siteUrl } : {}),
  };
  const auth = config.auth === false ? null : createOminityAuthRouteHandler({
    ...(config.auth ?? {}),
    ...shared,
    basePath: `${basePath}/auth`,
  });
  const proxy = config.proxy === false ? null : createOminityProxyRouteHandler({
    ...(config.proxy ?? {}),
    ...shared,
    basePath: `${basePath}/ominity`,
  });
  const draft = config.draft === false ? null : createOminityDraftRouteHandlers({
    ...(config.draft ?? {}),
    ...(config.config ? { config: config.config } : {}),
  });
  const devTool = config.devTool ? createOminityDebugRouteHandlers({ enabled: true }) : null;

  const dispatch = (method: OminityRouteMethod): Handler => async (request) => {
    const pathname = new URL(request.url).pathname.replace(/\/+$/, "");
    if (!pathname.startsWith(`${basePath}/`)) return json(404, "Route not found.", "not_found");
    const path = pathname.slice(basePath.length + 1);
    const segments = path.split("/").filter(Boolean).map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

    if (segments[0] === "auth" && auth) {
      if (method !== "GET" && method !== "POST") return json(405, "Method not allowed.", "method_not_allowed", { Allow: "GET, POST" });
      return auth(request, segments.slice(1));
    }
    if (segments[0] === "ominity" && proxy) return proxy(request);
    if (path === "draft" && draft) {
      return method === "GET" ? draft.GET(request) : json(405, "Method not allowed.", "method_not_allowed", { Allow: "GET" });
    }
    if (path === "dev-tool/requests" && devTool) {
      if (method === "GET") return devTool.GET(request);
      if (method === "DELETE") return devTool.DELETE();
      return json(405, "Method not allowed.", "method_not_allowed", { Allow: "GET, DELETE" });
    }
    return json(404, "Route not found.", "not_found");
  };

  return {
    GET: dispatch("GET"),
    POST: dispatch("POST"),
    PATCH: dispatch("PATCH"),
    PUT: dispatch("PUT"),
    DELETE: dispatch("DELETE"),
  };
}
