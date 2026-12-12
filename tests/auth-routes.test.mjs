import assert from "node:assert/strict";
import { test } from "node:test";

import { createOminityAuthRouteHandlers } from "../dist/auth/server/index.js";
import { resetOminityServerClients } from "../dist/sdk/server/index.js";
import {
  account,
  cookieHeader,
  fakeChannelApi,
  hal,
  OMINITY_URL,
  problem,
  setCookies,
  testConfig,
  tokens,
} from "./fixtures/channel-api.mjs";

const SITE = "https://store.example.test";
const handlers = () => createOminityAuthRouteHandlers({ config: testConfig, siteUrl: SITE });

function post(path, body, cookies = {}, headers = {}) {
  return new Request(`${SITE}/api/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: SITE, Cookie: cookieHeader(cookies), ...headers },
    body: JSON.stringify(body ?? {}),
  });
}

function get(path, cookies = {}) {
  return new Request(`${SITE}/api/auth/${path}`, { headers: { Cookie: cookieHeader(cookies) } });
}

test("password sign-in keeps the tokens in the sealed session cookie and answers only the user", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "POST auth/token": () => hal(tokens("1")),
    "GET account": () => hal(account),
  });
  t.after(api.restore);

  const response = await handlers().POST(post("login", { email: "jamie@example.test", password: "correct horse" }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, "authenticated");
  assert.equal(body.user.id, 7);
  assert.equal(JSON.stringify(body).includes("at_1"), false, "the access token never reaches the browser");

  const cookies = setCookies(response);
  assert.ok(cookies.ominity_session.startsWith("o3."), "sealed session");
  assert.equal(cookies.ominity_session.includes("at_1"), false);
  assert.match(response.headers.getSetCookie().find((c) => c.startsWith("ominity_session=")), /HttpOnly/);

  const token = api.calls.find((call) => call.path === "auth/token");
  assert.equal(token.body.grant_type, "password");
  assert.equal(token.body.client_id, "storefront");
  assert.equal(token.headers.get("ominity-key"), "pk_test_123");
  assert.equal(api.calls.find((call) => call.path === "account").headers.get("authorization"), "Bearer at_1");

  // The cookie reads back as the signed-in user.
  const me = await handlers().GET(get("me", cookies));
  assert.equal((await me.json()).status, "authenticated");
});

test("a sign-in with MFA keeps the MFA token server-side until the second step", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "POST auth/token": (call) => call.body.grant_type === "password"
      ? problem(401, "mfa_required", "A second step is needed.", {
        error: "mfa_required",
        mfa_token: "mfa_secret",
        mfa_methods: [{ method: "authenticator", hint: null }, { method: "sms", hint: "•••• 56" }],
      })
      : call.body.grant_type === "mfa" && call.body.code === "123456"
        ? hal(tokens("2"))
        : problem(400, "invalid_grant", "The code is not valid."),
    "POST auth/mfa/send": () => hal(null, 204),
    "GET account": () => hal(account),
  });
  t.after(api.restore);

  const login = await handlers().POST(post("login", { email: "jamie@example.test", password: "pw" }));
  const state = await login.json();
  assert.deepEqual(state, {
    status: "mfa_required",
    methods: [{ method: "authenticator", hint: null }, { method: "sms", hint: "•••• 56" }],
    email: "jamie@example.test",
  });
  assert.equal(JSON.stringify(state).includes("mfa_secret"), false);
  const flow = setCookies(login);
  assert.ok(flow.ominity_auth_flow);
  assert.equal(flow.ominity_session, undefined);

  // `me` reports the pending step from the flow cookie.
  assert.equal((await (await handlers().GET(get("me", flow))).json()).status, "mfa_required");

  const send = await handlers().POST(post("mfa/send", { method: "sms" }, flow));
  assert.equal(send.status, 200);
  const sent = api.calls.find((call) => call.path === "auth/mfa/send").body;
  assert.deepEqual([sent.mfa_token, sent.method, sent.client_id], ["mfa_secret", "sms", "storefront"]);

  const wrong = await handlers().POST(post("mfa/verify", { method: "authenticator", code: "000000" }, flow));
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).code, "invalid_grant");

  const verified = await handlers().POST(post("mfa/verify", { method: "authenticator", code: "123456" }, flow));
  assert.equal((await verified.json()).status, "authenticated");
  const cookies = setCookies(verified);
  assert.ok(cookies.ominity_session);
  assert.equal(cookies.ominity_auth_flow, "", "the flow cookie is cleared");
  const mfa = api.calls.filter((call) => call.path === "auth/token").at(-1).body;
  assert.deepEqual([mfa.grant_type, mfa.mfa_token, mfa.method], ["mfa", "mfa_secret", "authenticator"]);

  // Without the flow cookie there is nothing to finish.
  const expired = await handlers().POST(post("mfa/verify", { method: "authenticator", code: "123456" }));
  assert.equal(expired.status, 401);
});

test("an expired session is refreshed once and the rotated tokens are stored", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "POST auth/token": (call) => call.body.grant_type === "refresh_token" && call.body.refresh_token === "rt_old"
      ? hal(tokens("new"))
      : hal(tokens("first", 1)),
    "GET account": () => hal(account),
  });
  t.after(api.restore);

  // Sign in with a token that expires right away.
  const login = await handlers().POST(post("email-code/verify", { email: "jamie@example.test", code: "123456" }));
  const first = setCookies(login);
  assert.equal(api.calls[0].body.grant_type, "email_code");

  // Stand in a session whose refresh token is rt_old (sealed by the package itself).
  const { createOminitySession, sealOminitySession } = await import("../dist/auth/server/index.js");
  const session = createOminitySession({ access_token: "at_old", refresh_token: "rt_old", expires_in: 1 }, undefined, Date.now() - 10_000);
  const sealed = await sealOminitySession(session, testConfig.sessionSecret);
  const [a, b] = await Promise.all([
    handlers().GET(get("me", { ...first, ominity_session: sealed })),
    handlers().GET(get("me", { ...first, ominity_session: sealed })),
  ]);
  assert.equal((await a.json()).status, "authenticated");
  assert.equal((await b.json()).status, "authenticated");
  const refreshes = api.calls.filter((call) => call.body?.grant_type === "refresh_token");
  assert.equal(refreshes.length, 1, "concurrent requests share one refresh");
  assert.ok(setCookies(a).ominity_session);
  assert.equal(api.calls.at(-1).headers.get("authorization"), "Bearer at_new");
});

test("a refresh token Ominity no longer accepts signs out", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({ "POST auth/token": () => problem(400, "invalid_grant", "Expired.") });
  t.after(api.restore);
  const { createOminitySession, sealOminitySession } = await import("../dist/auth/server/index.js");
  const sealed = await sealOminitySession(
    createOminitySession({ access_token: "at", refresh_token: "rt_revoked", expires_in: 1 }, undefined, Date.now() - 10_000),
    testConfig.sessionSecret,
  );
  const response = await handlers().GET(get("me", { ominity_session: sealed }));
  assert.equal((await response.json()).status, "anonymous");
  assert.equal(setCookies(response).ominity_session, "");
});

test("sign-out revokes the tokens at Ominity and clears the cookies", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "POST auth/token": () => hal(tokens("9")),
    "GET account": () => hal(account),
    "POST auth/sign-out": () => hal(null, 204),
  });
  t.after(api.restore);
  const cookies = setCookies(await handlers().POST(post("login", { email: "jamie@example.test", password: "pw" })));

  const response = await handlers().POST(post("logout", {}, cookies));
  assert.equal((await response.json()).status, "anonymous");
  const signOut = api.calls.find((call) => call.path === "auth/sign-out");
  assert.equal(signOut.headers.get("authorization"), "Bearer at_9");
  assert.equal(setCookies(response).ominity_session, "");
});

test("cross-site posts are refused before anything reaches Ominity", async (t) => {
  const api = fakeChannelApi({});
  t.after(api.restore);
  const response = await handlers().POST(post("login", { email: "a@b.test", password: "x" }, {}, { Origin: "https://evil.test" }));
  assert.equal(response.status, 403);
  assert.equal(api.calls.length, 0);
});

test("hosted sign-in uses PKCE: the verifier stays in the flow cookie and the callback exchanges the code", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "GET channel": () => hal({ resource: "channel", id: 3, name: "Store", identifier: "store", domains: [] }),
    "POST auth/token": () => hal(tokens("pkce")),
    "GET account": () => hal(account),
  });
  t.after(api.restore);

  const start = await handlers().GET(get("sign-in?returnTo=%2Faccount"));
  assert.equal(start.status, 303);
  const location = new URL(start.headers.get("location"));
  assert.equal(location.origin, OMINITY_URL);
  assert.equal(location.pathname, "/sign-in/3/authorize", "the hosted page takes the channel's numeric id");
  assert.equal(location.searchParams.get("client_id"), "storefront");
  assert.equal(location.searchParams.get("redirect_uri"), `${SITE}/api/auth/callback`);
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  const state = location.searchParams.get("state");
  assert.ok(state && location.searchParams.get("code_challenge"));
  const flow = setCookies(start);

  const forged = await handlers().GET(get(`callback?code=abc&state=forged`, flow));
  assert.equal(forged.headers.get("location"), "/?authError=invalid_state");

  const done = await handlers().GET(get(`callback?code=abc&state=${state}`, flow));
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("location"), "/account");
  assert.ok(setCookies(done).ominity_session);
  const exchange = api.calls.find((call) => call.body?.grant_type === "authorization_code");
  assert.equal(exchange.body.code, "abc");
  assert.equal(exchange.body.redirect_uri, `${SITE}/api/auth/callback`);
  assert.ok(exchange.body.code_verifier.length >= 43, "the verifier goes to Ominity, never to the browser");
  assert.equal(location.href.includes(exchange.body.code_verifier), false);

  // Without the flow cookie the callback is refused.
  const stale = await handlers().GET(get(`callback?code=abc&state=${state}`));
  assert.equal(stale.headers.get("location"), "/?authError=sign_in_expired");
});

test("social sign-in asks Ominity for the provider URL with a PKCE challenge", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "POST auth/social-providers/google/authorize": () => hal({ url: "https://accounts.provider.test/authorize?x=1" }),
  });
  t.after(api.restore);
  const response = await handlers().GET(get("social/google/start"));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://accounts.provider.test/authorize?x=1");
  const body = api.calls[0].body;
  assert.equal(body.code_challenge_method, "S256");
  assert.equal(body.redirect_uri, `${SITE}/api/auth/callback`);
  assert.ok(body.state && body.code_challenge);
});

test("a sign-up that needs verification waits for the emailed code, which confirms the address and signs in", async (t) => {
  resetOminityServerClients();
  const api = fakeChannelApi({
    "POST auth/sign-up": () => hal({ emailVerification: true }, 202),
    "POST auth/token": (call) => call.body.grant_type === "email_code" && call.body.code === "482913"
      ? hal(tokens("3"))
      : problem(400, "invalid_grant", "The code is not valid."),
    "GET account": () => hal(account),
  });
  t.after(api.restore);
  const response = await handlers().POST(post("register", {
    email: "New@Example.test",
    password: "secret-pass",
    firstName: "New",
    marketingTopics: ["news"],
    consentText: "Send me news",
    role: "admin",
  }));
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.status, "verification_required");
  assert.equal(body.email, "new@example.test");
  assert.equal(api.calls[0].body.role, undefined, "only sign-up fields are passed on");
  assert.deepEqual([api.calls[0].body.firstName, api.calls[0].body.marketingTopics, api.calls[0].body.consentText], ["New", ["news"], "Send me news"]);
  assert.equal(api.calls.length, 1, "no sign-in attempt while the address is unverified");

  // The code alone is enough: the address comes from the flow cookie.
  const confirmed = await handlers().POST(post("email-verification/confirm", { code: "482913" }, setCookies(response)));
  assert.equal((await confirmed.json()).status, "authenticated");
  const grant = api.calls.find((call) => call.path === "auth/token").body;
  assert.deepEqual([grant.grant_type, grant.email, grant.code], ["email_code", "new@example.test", "482913"]);
});

test("a sign-up without verification signs in with the password; a refused password leads to the code step", async (t) => {
  resetOminityServerClients();
  let known = false;
  const api = fakeChannelApi({
    "POST auth/sign-up": () => hal({ emailVerification: false }, 202),
    "POST auth/token": () => known ? problem(400, "invalid_grant", "The credentials are not valid.") : hal(tokens("4")),
    "GET account": () => hal(account),
  });
  t.after(api.restore);
  const created = await handlers().POST(post("register", { email: "new@example.test", password: "secret-pass" }));
  assert.equal((await created.json()).status, "authenticated");
  assert.ok(setCookies(created).ominity_session);

  // An address that already had an account got a sign-in code instead; the answer doesn't tell it exists.
  known = true;
  const existing = await handlers().POST(post("register", { email: "new@example.test", password: "other-pass" }));
  assert.equal(existing.status, 201);
  assert.equal((await existing.json()).status, "verification_required");
});
