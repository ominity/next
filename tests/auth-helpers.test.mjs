import assert from "node:assert/strict";
import { test } from "node:test";

import { HTTPClient } from "@ominity/api-typescript";
import { NextRequest } from "next/server";

import { OminityActionError } from "../dist/actions/index.js";
import { createAuthClient, pathWithReturnTo, safeReturnTo } from "../dist/auth/index.js";
import {
  createOminityAuthLoginRouteHandler,
  listOminitySocialProviders,
  redirectIfOminitySignedIn,
} from "../dist/auth/server/index.js";
import { handleOminitySocialLoginRedirect } from "../dist/next/auth-proxy.js";
import { passkeyErrorCode, readEmailCodeLink } from "../dist/react/index.js";
import { OMINITY_NO_RETRIES, withoutRetries } from "../dist/sdk/index.js";

const SECRET = "s".repeat(40);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/hal+json" } });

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

test("withoutRetries keeps a caller's own retry policy", () => {
  assert.deepEqual(withoutRetries(), OMINITY_NO_RETRIES);
  assert.deepEqual(withoutRetries({ timeoutMs: 5 }), { timeoutMs: 5, ...OMINITY_NO_RETRIES });
  const own = { retries: { strategy: "backoff" } };
  assert.equal(withoutRetries(own), own);
});

test("code checks, code sends and one-time grants reach Ominity once, even on a server error", async () => {
  const calls = [];
  const fetcher = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
    return new Response(JSON.stringify({ status: 503, title: "Service Unavailable" }), { status: 503, headers: { "Content-Type": "application/json" } });
  };
  const client = createAuthClient({ sdk: { serverURL: "https://tenant.ominity.test/api", httpClient: new HTTPClient({ fetcher }) } });

  await assert.rejects(client.validateUserMfaCode({ userId: 7, method: "authenticator", code: "123456" }));
  await assert.rejects(client.sendUserMfaCode({ userId: 7, method: "email" }));
  await assert.rejects(client.validateUserRecoveryCode({ userId: 7, code: "ABC-123" }));
  await assert.rejects(client.disableUserMfaMethod({ userId: 7, method: "email", code: "123456" }));
  await assert.rejects(client.regenerateUserRecoveryCodes({ userId: 7, confirm: true, method: "email", code: "123456" }));
  await assert.rejects(client.issueToken({ grantType: "password", username: "jamie@example.com", password: "x", clientId: "c", clientSecret: "s" }));

  assert.equal(calls.length, 6, calls.join("\n"));
});

test("listOminitySocialProviders returns the enabled providers without secrets", async () => {
  const fetcher = async () => json({
    _embedded: {
      socialproviders: [
        { resource: "socialprovider", id: 4, provider: "google", name: "Google", icon: "", isEnabled: true, clientSecret: "secret", updatedAt: "2026-11-01T00:00:00Z", createdAt: "2026-11-01T00:00:00Z", _links: { self: { href: "https://tenant.ominity.test/api/v1/settings/socialproviders/4", type: "application/hal+json" } } },
        { resource: "socialprovider", id: 5, provider: "github", name: "GitHub", icon: "", isEnabled: false, updatedAt: "2026-11-01T00:00:00Z", createdAt: "2026-11-01T00:00:00Z", _links: { self: { href: "https://tenant.ominity.test/api/v1/settings/socialproviders/5", type: "application/hal+json" } } },
      ],
    },
    count: 2,
  });
  const providers = await listOminitySocialProviders({
    ominityBaseUrl: "https://tenant.ominity.test/api",
    ominityApiKey: "key",
    sdkHttpClient: new HTTPClient({ fetcher }),
  });

  assert.deepEqual(providers, [{ id: 4, provider: "google", name: "Google", icon: "", isEnabled: true }]);
});

test("redirectIfOminitySignedIn sends signed-in visitors to a safe returnTo outside the auth pages", async () => {
  const values = new Map();
  globalThis.__ominityTestCookies = {
    get: (name) => (values.has(name) ? { value: values.get(name) } : undefined),
    set: (name, value, options = {}) => (options.maxAge === 0 ? values.delete(name) : values.set(name, value)),
  };
  const fetcher = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path.includes("oauth")) return json({ token_type: "Bearer", expires_in: 3600, access_token: "a", refresh_token: "r" });
    if (path === "/api/v1/me") return json({ resource: "user", id: 7, firstName: "Jamie", email: "jamie@example.com", isMfaEnabled: false });
    if (path === "/api/v1/users/7/mfa-methods") return json({ _embedded: { user_mfa_methods: [] }, count: 0 });
    return json({}, 404);
  };
  const config = {
    ominityBaseUrl: "https://tenant.ominity.test/api",
    authClientId: "client",
    authClientSecret: "secret",
    authSessionSecret: SECRET,
    sdkHttpClient: new HTTPClient({ fetcher }),
  };

  await redirectIfOminitySignedIn(config, { returnTo: "/account" }); // Signed out: nothing happens.

  const login = await createOminityAuthLoginRouteHandler(config)(new Request("https://store.example.com/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "jamie@example.com", password: "correct horse" }),
  }));
  const body = await login.json();
  assert.equal(body.status, "authenticated", JSON.stringify(body));

  const target = async (returnTo) => {
    try {
      await redirectIfOminitySignedIn(config, { returnTo, home: "/dashboard" });
    } catch (error) {
      return String(error.digest).split(";")[2];
    }
    return null;
  };
  assert.equal(await target("/account"), "/account");
  assert.equal(await target("/auth/login"), "/dashboard");
  assert.equal(await target("//evil.example"), "/dashboard");
  globalThis.__ominityTestCookies = undefined;
});

test("handleOminitySocialLoginRedirect strips the result from the URL and hands the error to the login page once", () => {
  const options = { loginPath: "/auth/login" };

  const success = handleOminitySocialLoginRedirect(new NextRequest("https://app.example.com/?socialLogin=success&socialProviderId=4&tab=x"), options);
  assert.equal(success.status, 307);
  assert.equal(success.headers.get("location"), "https://app.example.com/?tab=x");
  assert.equal(success.cookies.get("ominity_social_error"), undefined);

  const failed = handleOminitySocialLoginRedirect(new NextRequest("https://app.example.com/auth/login?socialLogin=error&socialError=SOCIAL_ACCOUNT_NOT_LINKED&socialProviderId=4"), options);
  assert.equal(failed.headers.get("location"), "https://app.example.com/auth/login");
  const cookie = failed.cookies.get("ominity_social_error");
  assert.equal(cookie.value, "SOCIAL_ACCOUNT_NOT_LINKED");
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.path, "/auth/login");

  const injected = handleOminitySocialLoginRedirect(new NextRequest("https://app.example.com/auth/login?socialError=%3Cscript%3E"), options);
  assert.equal(injected.cookies.get("ominity_social_error"), undefined);

  const login = new NextRequest("https://app.example.com/auth/login", { headers: { cookie: "ominity_social_error=SOCIAL_ACCOUNT_NOT_LINKED" } });
  const shown = handleOminitySocialLoginRedirect(login, options);
  assert.equal(shown.headers.get("x-middleware-rewrite"), "https://app.example.com/auth/login?socialError=SOCIAL_ACCOUNT_NOT_LINKED");
  assert.equal(shown.cookies.get("ominity_social_error").value, "");

  assert.equal(handleOminitySocialLoginRedirect(new NextRequest("https://app.example.com/auth/login"), options), null);
  assert.equal(handleOminitySocialLoginRedirect(new NextRequest("https://app.example.com/dashboard"), options), null);
});
