import { NextResponse, type NextRequest } from "next/server";

/** The query parameters the social login callback adds to the page it redirects to. */
export const OMINITY_SOCIAL_LOGIN_PARAMS = ["socialLogin", "socialError", "socialProviderId"] as const;

export const DEFAULT_SOCIAL_LOGIN_ERROR_COOKIE = "ominity_social_error";

/** Codes from the social login callback look like `SOCIAL_LOGIN_FAILED`; anything else is not passed on. */
const SOCIAL_ERROR_CODE = /^[A-Z][A-Z_]{0,63}$/;

export interface OminitySocialLoginProxyOptions {
  /** The page failed social logins land on (`socialLoginFailurePath`); it gets the error as `?socialError=` once. */
  readonly loginPath: string;
  /** Carries the error from the redirect to that page. Default `ominity_social_error`. */
  readonly cookieName?: string | undefined;
}

/**
 * Keeps social login results out of the address bar. Call it first in `proxy.ts` (`middleware.ts` before Next 16)
 * and return its response when it gives one:
 *
 * - On any page the callback redirected to with `?socialLogin=…&socialError=…&socialProviderId=…`, it redirects to the
 *   same URL without them. An error code goes along in a one-minute HttpOnly cookie.
 * - On `loginPath`, it hands that error to the page as `?socialError=CODE` through a rewrite (the browser keeps the
 *   clean URL) and clears the cookie, so a reload doesn't show it again.
 *
 * The proxy's `matcher` must include the social login success, MFA and failure paths.
 */
export function handleOminitySocialLoginRedirect(
  request: NextRequest,
  options: OminitySocialLoginProxyOptions,
): NextResponse | null {
  const cookieName = options.cookieName ?? DEFAULT_SOCIAL_LOGIN_ERROR_COOKIE;
  const { pathname, searchParams } = request.nextUrl;

  if (OMINITY_SOCIAL_LOGIN_PARAMS.some((param) => searchParams.has(param))) {
    const url = request.nextUrl.clone();
    const error = url.searchParams.get("socialError");
    for (const param of OMINITY_SOCIAL_LOGIN_PARAMS) url.searchParams.delete(param);

    const response = NextResponse.redirect(url);
    if (error && SOCIAL_ERROR_CODE.test(error)) {
      response.cookies.set(cookieName, error, {
        httpOnly: true,
        sameSite: "lax",
        secure: request.nextUrl.protocol === "https:",
        path: options.loginPath,
        maxAge: 60,
      });
    }
    return response;
  }

  if (pathname !== options.loginPath) return null;

  const error = request.cookies.get(cookieName)?.value;
  if (!error) return null;

  const url = request.nextUrl.clone();
  if (SOCIAL_ERROR_CODE.test(error)) url.searchParams.set("socialError", error);
  const response = NextResponse.rewrite(url);
  response.cookies.set(cookieName, "", { path: options.loginPath, maxAge: 0 });
  return response;
}
