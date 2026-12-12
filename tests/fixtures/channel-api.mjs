// A small stand-in for the Channel API: routes by method and path, records every call.
export const OMINITY_URL = "https://ominity.test";
export const API = `${OMINITY_URL}/api/channel/v1`;
export const SESSION_SECRET = "s".repeat(40);

export const testConfig = {
  url: OMINITY_URL,
  publishableKey: "pk_test_123",
  storefrontClientId: "storefront",
  sessionSecret: SESSION_SECRET,
};

export function hal(body, status = 200, headers = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/hal+json", ...headers },
  });
}

export function problem(status, code, detail, extra = {}) {
  return new Response(JSON.stringify({ status, code, title: detail, detail, ...extra }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

/**
 * Replaces `globalThis.fetch`. `routes` maps `"METHOD path"` (path below `/api/channel/v1/`, without query) to a
 * handler `(call) => Response`; unknown routes answer 404.
 */
export function fakeChannelApi(routes) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const url = new URL(request.url);
    const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    let body;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
    const path = url.href.startsWith(API) ? url.pathname.slice("/api/channel/v1/".length) : url.href;
    const call = { method: request.method, path, url, headers: request.headers, body };
    calls.push(call);
    const handler = routes[`${request.method} ${path}`];
    return handler ? handler(call) : problem(404, "not_found", `No route for ${request.method} ${path}`);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

export function tokens(suffix = "1", expiresIn = 3600) {
  return { token_type: "Bearer", expires_in: expiresIn, access_token: `at_${suffix}`, refresh_token: `rt_${suffix}` };
}

export const account = { resource: "account", id: 7, firstName: "Jamie", lastName: "Peeters", email: "jamie@example.test", phone: null, phoneVerifiedAt: null, avatar: null, language: "en", isMfaEnabled: false };

/** The `Set-Cookie` values of a response as `{ name: value }` (cleared cookies have an empty value). */
export function setCookies(response) {
  const values = response.headers.getSetCookie?.() ?? [];
  return Object.fromEntries(values.map((cookie) => {
    const [pair] = cookie.split(";");
    const index = pair.indexOf("=");
    return [pair.slice(0, index), decodeURIComponent(pair.slice(index + 1))];
  }));
}

export function cookieHeader(cookies) {
  return Object.entries(cookies).filter(([, value]) => value !== "").map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; ");
}
