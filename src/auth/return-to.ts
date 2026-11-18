const PARSE_BASE = "http://ominity.invalid";

/**
 * A `returnTo` (or `next`, `redirect`, …) query value made safe to redirect to: only a path on this site. Anything else
 * — an absolute URL, `//evil.example`, `/\evil.example`, a path with tabs or newlines that browsers strip into one of
 * those — gives `fallback`, so the parameter can't be used as an open redirect. The result is normalized
 * (`/a/../b` → `/b`) and keeps its query and fragment.
 */
export function safeReturnTo(value: string | null | undefined, fallback = "/"): string {
  if (typeof value !== "string" || !value.startsWith("/")) return fallback;

  try {
    const url = new URL(value, PARSE_BASE);
    if (url.origin !== PARSE_BASE) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * `path` with `returnTo` in its query when it leads somewhere other than `home`, e.g.
 * `pathWithReturnTo("/auth/login", "/account")` → `/auth/login?returnTo=%2Faccount`. Unsafe values are dropped.
 */
export function pathWithReturnTo(
  path: string,
  returnTo: string | null | undefined,
  options: { readonly home?: string | undefined; readonly param?: string | undefined } = {},
): string {
  const home = options.home ?? "/";
  const target = safeReturnTo(returnTo, home);
  if (target === home) return path;

  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${options.param ?? "returnTo"}=${encodeURIComponent(target)}`;
}
