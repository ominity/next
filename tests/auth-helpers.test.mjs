import assert from "node:assert/strict";
import { test } from "node:test";

import { OminityActionError } from "../dist/actions/index.js";
import { pathWithReturnTo, safeReturnTo } from "../dist/auth/index.js";
import { createOminityAuthRouteHandlers, listOminitySocialProviders, redirectIfOminitySignedIn } from "../dist/auth/server/index.js";
import { passkeyErrorCode, readEmailCodeLink } from "../dist/react/index.js";
import { resetOminityServerClients } from "../dist/sdk/server/index.js";
import { account, fakeChannelApi, hal, setCookies, testConfig, tokens } from "./fixtures/channel-api.mjs";


test("safeReturnTo only lets paths on this site through", () => {
  assert.equal(safeReturnTo("/account?tab=security#passkeys"), "/account?tab=security#passkeys");
  assert.equal(safeReturnTo("/a/../b"), "/b");
  for (const unsafe of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "javascript:alert(1)", "account", "", null, undefined]) {
    assert.equal(safeReturnTo(unsafe), "/", JSON.stringify(unsafe));
  }
  assert.equal(safeReturnTo("//evil.example", "/dashboard"), "/dashboard");
});

test("pathWithReturnTo adds only a safe destination other than home", () => {
  assert.equal(pathWithReturnTo("/auth/login", "/account"), "/auth/login?returnTo=%2Faccount");
  assert.equal(pathWithReturnTo("/auth/login", "/"), "/auth/login");
  assert.equal(pathWithReturnTo("/auth/login", "//evil.example"), "/auth/login");
  assert.equal(pathWithReturnTo("/auth/login?x=1", "/account", { param: "next" }), "/auth/login?x=1&next=%2Faccount");
});

test("readEmailCodeLink reads the email and code from the link's fragment", () => {
  assert.deepEqual(readEmailCodeLink("#email=Jamie%40Example.com&code=123-456"), { email: "jamie@example.com", code: "123456" });
  assert.deepEqual(readEmailCodeLink("#email=not-an-email&code=12"), { email: null, code: null });
  assert.deepEqual(readEmailCodeLink(""), { email: null, code: null });
});

test("passkeyErrorCode gives one spelling for sign-in and management errors", () => {
  assert.equal(passkeyErrorCode(new OminityActionError("x", 0, "PASSKEY_CANCELLED")), "PASSKEY_CANCELLED");
  assert.equal(passkeyErrorCode(new OminityActionError("x", 403, "passkey.reauthentication_required")), "PASSKEY_REAUTHENTICATION_REQUIRED");
  assert.equal(passkeyErrorCode(new OminityActionError("x", 422, "channel.url_not_allowed")), "PASSKEY_NOT_AVAILABLE");
  assert.equal(passkeyErrorCode(new OminityActionError("x", 422, "VALIDATION_ERROR", { reason: "channel.url_not_allowed" })), "PASSKEY_NOT_AVAILABLE");
  assert.equal(passkeyErrorCode(new OminityActionError("x", 422, "PASSKEY_NOT_AVAILABLE")), "PASSKEY_NOT_AVAILABLE");
  assert.equal(passkeyErrorCode(new OminityActionError("x", 429, "TOO_MANY_REQUESTS")), "PASSKEY_RATE_LIMITED");
  assert.equal(passkeyErrorCode(new Error("boom")), "PASSKEY_FAILED");
});

test("OminityActionError.retryAfter reads Ominity's wait in whole seconds", () => {
  assert.equal(new OminityActionError("x", 429, "RATE_LIMITED", { retryAfter: 89.2 }).retryAfter, 90);
  assert.equal(new OminityActionError("x", 429, "RATE_LIMITED").retryAfter, undefined);
  assert.equal(new OminityActionError("x", 429, "RATE_LIMITED", { retryAfter: -1 }).retryAfter, undefined);
});

test("listOminitySocialProviders returns the channel's providers with only their id, key, name and icon", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "GET auth/social-providers": () => hal({
      _embedded: { social_providers: [{ resource: "social_provider", id: 4, provider: "google", name: "Google", icon: null, clientSecret: "never" }] },
      count: 1,
      _links: {},
    }),
  });
  t.after(api.restore);
  const providers = await listOminitySocialProviders({ config: testConfig });
  assert.deepEqual(providers, [{ id: 4, provider: "google", name: "Google", icon: null }]);
});

test("redirectIfOminitySignedIn sends signed-in visitors to a safe returnTo outside the auth pages", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({ "POST auth/token": () => hal(tokens("1")), "GET account": () => hal(account) });
  t.after(api.restore);
  const values = new Map();
  globalThis.__ominityTestCookies = { get: (name) => (values.has(name) ? { value: values.get(name) } : undefined) };
  t.after(() => { globalThis.__ominityTestCookies = undefined; });

  await redirectIfOminitySignedIn({ config: testConfig, returnTo: "/account" }); // Signed out: nothing happens.

  const { POST } = createOminityAuthRouteHandlers({ config: testConfig, siteUrl: "https://store.example.test" });
  const login = await POST(new Request("https://store.example.test/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://store.example.test" },
    body: JSON.stringify({ email: "jamie@example.test", password: "correct horse" }),
  }));
  values.set("ominity_session", setCookies(login).ominity_session);

  const target = async (returnTo) => {
    try {
      await redirectIfOminitySignedIn({ config: testConfig, returnTo, home: "/dashboard" });
    } catch (error) {
      return String(error.digest).split(";")[2];
    }
    return null;
  };
  assert.equal(await target("/account"), "/account");
  assert.equal(await target("/auth/login"), "/dashboard");
  assert.equal(await target("//evil.example"), "/dashboard");
});
