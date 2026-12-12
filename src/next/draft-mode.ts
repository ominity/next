import { safeReturnTo } from "../auth/return-to.js";
import { readOminityConfig, type OminityConfig } from "../config.js";
import { createOminityServerClient } from "../sdk/server/clients.js";
import { isSecureRequest, serializeCookie } from "../server/cookies.js";

/** The query parameter of Ominity's preview links (`https://shop.example/page?ominityPreview=prv_…`). */
export const OMINITY_PREVIEW_QUERY_PARAM = "ominityPreview";
/** Holds the preview token for the rest of the browser session (readable by the browser clients). */
export const DEFAULT_OMINITY_PREVIEW_COOKIE = "ominity_preview";

const PREVIEW_TOKEN = /^prv_[A-Za-z0-9_\-]{8,256}$/;

export function isOminityPreviewToken(value: string | null | undefined): value is string {
  return typeof value === "string" && PREVIEW_TOKEN.test(value);
}

export interface ResolveDraftModeInput {
  readonly preview?: boolean;
  readonly useNextDraftMode?: boolean;
}

export async function resolveDraftMode(input: ResolveDraftModeInput = {}): Promise<boolean> {
  if (typeof input.preview === "boolean") return input.preview;
  if (input.useNextDraftMode !== true) return false;
  try {
    const { draftMode } = await import("next/headers");
    return Boolean((await draftMode()).isEnabled);
  } catch {
    return false;
  }
}

/**
 * The preview token of this request in a server component: set while Next's draft mode is on and the draft route
 * stored a token. Pass it as `preview` to the CMS client (`Ominity-Preview`).
 */
export async function getOminityPreviewToken(cookieName = DEFAULT_OMINITY_PREVIEW_COOKIE): Promise<string | undefined> {
  try {
    const { cookies, draftMode } = await import("next/headers");
    if (!(await draftMode()).isEnabled) return undefined;
    const value = (await cookies()).get(cookieName)?.value;
    return isOminityPreviewToken(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export interface OminityDraftRouteOptions {
  readonly config?: OminityConfig | undefined;
  /** The query parameter with the page to open. Defaults to `slug`. */
  readonly redirectQueryParam?: string | undefined;
  /** `?disable=true` ends the preview. */
  readonly disableQueryParam?: string | undefined;
  readonly cookieName?: string | undefined;
  /** Checks the token with Ominity (`GET preview`) before turning draft mode on. Defaults to true. */
  readonly verify?: boolean | undefined;
}

/**
 * The draft route (`app/api/draft/route.ts` → `export const { GET } = createOminityDraftRouteHandlers()`):
 *
 * - `/api/draft?ominityPreview=prv_…&slug=/about` checks the token, turns Next's draft mode on, keeps the token in
 *   the `ominity_preview` session cookie and opens the page;
 * - `/api/draft?disable=true&slug=/about` ends the preview.
 */
export function createOminityDraftRouteHandlers(options: OminityDraftRouteOptions = {}): {
  readonly GET: (request: Request) => Promise<Response>;
} {
  const redirectQueryParam = options.redirectQueryParam ?? "slug";
  const disableQueryParam = options.disableQueryParam ?? "disable";
  const cookieName = options.cookieName ?? DEFAULT_OMINITY_PREVIEW_COOKIE;

  return {
    async GET(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const target = safeReturnTo(url.searchParams.get(redirectQueryParam), "/");
      const { draftMode } = await import("next/headers");
      const draft = await draftMode();
      const secure = isSecureRequest(request);
      const redirect = (cookie: string) => new Response(null, {
        status: 307,
        headers: { Location: new URL(target, request.url).toString(), "Set-Cookie": cookie, "Cache-Control": "no-store" },
      });

      if (url.searchParams.get(disableQueryParam) === "true") {
        draft.disable();
        return redirect(serializeCookie(cookieName, "", { maxAgeSeconds: 0, httpOnly: false, secure }));
      }

      const token = url.searchParams.get(OMINITY_PREVIEW_QUERY_PARAM);
      if (!isOminityPreviewToken(token)) {
        return Response.json({ error: "The preview link is not valid.", code: "preview.invalid" }, { status: 400 });
      }

      if (options.verify !== false) {
        try {
          const state = await createOminityServerClient({
            config: options.config ?? readOminityConfig(),
            request,
            preview: token,
          }).preview();
          if (!state.active) throw new Error("inactive");
        } catch {
          return Response.json({ error: "This preview has ended or is not valid.", code: "preview.expired" }, { status: 401 });
        }
      }

      draft.enable();
      return redirect(serializeCookie(cookieName, token, { httpOnly: false, secure }));
    },
  };
}

/**
 * For `proxy.ts` (`middleware.ts` before Next 16): sends a preview link (`?ominityPreview=prv_…`) to the draft route,
 * which turns the preview on and opens the page without the token in its address. Returns null for other requests.
 */
export function ominityPreviewRedirect(request: Request, draftPath = "/api/draft"): Response | null {
  const url = new URL(request.url);
  const token = url.searchParams.get(OMINITY_PREVIEW_QUERY_PARAM);
  if (!token || url.pathname === draftPath) return null;
  url.searchParams.delete(OMINITY_PREVIEW_QUERY_PARAM);
  const target = `${url.pathname}${url.search}`;
  const location = new URL(draftPath, request.url);
  location.searchParams.set(OMINITY_PREVIEW_QUERY_PARAM, token);
  location.searchParams.set("slug", target);
  return Response.redirect(location, 307);
}
