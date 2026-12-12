import assert from "node:assert/strict";
import { test } from "node:test";

import { createOminitySession, sealOminitySession } from "../dist/auth/server/index.js";
import { createOminityProxyRouteHandler, proxiedApiPath, relativizeApiLinks } from "../dist/sdk/server/index.js";
import { API, cookieHeader, hal, problem, setCookies, testConfig } from "./fixtures/channel-api.mjs";

const SITE = "https://store.example.test";

function upstream(handler) {
  const calls = [];
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push({ url: new URL(request.url), method: request.method, headers: request.headers, body: request.method === "GET" ? undefined : await request.text() });
    return handler(calls.at(-1));
  };
  return { calls, proxy: createOminityProxyRouteHandler({ config: testConfig, siteUrl: SITE, fetch }) };
}

async function signedInCookies() {
  const session = createOminitySession({ access_token: "at_user", refresh_token: "rt_user", expires_in: 3600 }, 7);
  return { ominity_session: await sealOminitySession(session, testConfig.sessionSecret) };
}

test("the proxy forwards to the Channel API with the publishable key and the user's token", async () => {
  const { calls, proxy } = upstream(() => hal({ id: 7, _links: { self: { href: `${API}/account` }, orders: { href: `${API}/commerce/customers/3/orders?page=2` } } }));
  const response = await proxy(new Request(`${SITE}/api/ominity/account?include=x`, {
    headers: { Cookie: cookieHeader(await signedInCookies()), "Ominity-Customer": "3", "X-Evil": "1", Authorization: "Bearer forged" },
  }));
  assert.equal(response.status, 200);
  assert.equal(calls[0].url.href, `${API}/account?include=x`);
  assert.equal(calls[0].headers.get("ominity-key"), "pk_test_123");
  assert.equal(calls[0].headers.get("authorization"), "Bearer at_user", "the browser's own Authorization header is ignored");
  assert.equal(calls[0].headers.get("ominity-customer"), "3");
  assert.equal(calls[0].headers.get("x-evil"), null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body = await response.json();
  assert.equal(body._links.self.href, `${SITE}/api/channel/v1/account`, "links point at the site, where the user client sends them through the proxy");
});

test("without a session the proxy still forwards, anonymously", async () => {
  const { calls, proxy } = upstream(() => hal({ ok: true }));
  await proxy(new Request(`${SITE}/api/ominity/commerce/carts/c1`));
  assert.equal(calls[0].headers.get("authorization"), null);
  assert.equal(calls[0].headers.get("ominity-key"), "pk_test_123");
});

test("the secret key never leaves through the proxy", async () => {
  const fetch = async (input, init) => {
    assert.equal(new Request(input, init).headers.get("ominity-key"), "pk_test_123");
    return hal({});
  };
  const proxy = createOminityProxyRouteHandler({ config: { ...testConfig, secretKey: "sk_live_secret" }, fetch });
  await proxy(new Request(`${SITE}/api/ominity/channel`));
});

test("a 401 for the token signs out; a preview that ended does not", async () => {
  const cookies = await signedInCookies();
  const expired = upstream(() => problem(401, "unauthenticated", "Token revoked."));
  const response = await expired.proxy(new Request(`${SITE}/api/ominity/account`, { headers: { Cookie: cookieHeader(cookies) } }));
  assert.equal(response.status, 401);
  assert.equal(setCookies(response).ominity_session, "");

  const preview = upstream(() => problem(401, "preview.expired", "The preview ended."));
  const kept = await preview.proxy(new Request(`${SITE}/api/ominity/account`, { headers: { Cookie: cookieHeader(cookies) } }));
  assert.equal(setCookies(kept).ominity_session, undefined);
});

test("the proxy refuses cross-site writes, odd paths, other methods and large bodies", async () => {
  const { calls, proxy } = upstream(() => hal({}));
  const crossSite = await proxy(new Request(`${SITE}/api/ominity/account`, { method: "PATCH", headers: { Origin: "https://evil.test" }, body: "{}" }));
  assert.equal(crossSite.status, 403);
  assert.equal((await proxy(new Request(`${SITE}/api/ominity/a%5cb`))).status, 404);
  assert.equal((await proxy(new Request(`${SITE}/api/ominity/account`, { method: "OPTIONS" }))).status, 405);
  const large = await proxy(new Request(`${SITE}/api/ominity/account`, { method: "POST", headers: { Origin: SITE }, body: "x".repeat(1024 * 1024 + 1) }));
  assert.equal(large.status, 413);
  assert.equal(calls.length, 0);
});

test("upstream failures become 502/504 without details", async () => {
  const proxy = createOminityProxyRouteHandler({ config: testConfig, fetch: async () => { throw new TypeError("connect ECONNREFUSED 10.0.0.1"); } });
  const response = await proxy(new Request(`${SITE}/api/ominity/channel`));
  assert.equal(response.status, 502);
  assert.equal((await response.text()).includes("10.0.0.1"), false);
});

test("proxiedApiPath and relativizeApiLinks", () => {
  assert.equal(proxiedApiPath("/api/ominity/commerce/carts/1", "/api/ominity"), "commerce/carts/1");
  assert.equal(proxiedApiPath("/api/ominity/../admin", "/api/ominity"), null);
  assert.equal(proxiedApiPath("/api/ominity/a\\b", "/api/ominity"), null);
  assert.equal(proxiedApiPath("/elsewhere/x", "/api/ominity"), null);
  assert.equal(relativizeApiLinks(`{"href":"${API}/x"}`, API, SITE), `{"href":"${SITE}/api/channel/v1/x"}`);
});
