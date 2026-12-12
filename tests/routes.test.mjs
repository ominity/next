import assert from "node:assert/strict";
import { test } from "node:test";

import { createOminityRouteHandlers } from "../dist/routes/index.js";
import { fakeChannelApi, hal, testConfig } from "./fixtures/channel-api.mjs";

const SITE = "https://store.example.com";
const request = (path, init) => new Request(`${SITE}${path}`, init);

test("one catch-all serves the auth routes, the proxy, previews and the dev tool", async (t) => {
  const api = fakeChannelApi({ "GET channel": () => hal({ resource: "channel", id: 1 }) });
  t.after(api.restore);
  const routes = createOminityRouteHandlers({ config: testConfig, siteUrl: SITE, devTool: true });

  const proxied = await routes.GET(request("/api/ominity/channel"));
  assert.equal(proxied.status, 200);
  assert.equal(api.calls[0].path, "channel");

  const crossSite = await routes.POST(request("/api/auth/login", { method: "POST", headers: { Origin: "https://attacker.example" }, body: "{}" }));
  assert.equal(crossSite.status, 403);

  assert.equal((await routes.GET(request("/api/auth/me"))).status, 200);
  assert.equal((await routes.GET(request("/api/dev-tool/requests"))).status, 200);
  const wrongMethod = await routes.PUT(request("/api/auth/me", { method: "PUT" }));
  assert.equal(wrongMethod.status, 405);
  assert.equal((await routes.GET(request("/api/unknown"))).status, 404);
  assert.equal((await routes.GET(request("/elsewhere/auth/me"))).status, 404);
});

test("features can be switched off and the base path moved", async () => {
  const routes = createOminityRouteHandlers({ basePath: "/backend", config: testConfig, siteUrl: SITE, proxy: false, auth: false });
  assert.equal((await routes.GET(request("/backend/ominity/channel"))).status, 404);
  assert.equal((await routes.GET(request("/backend/auth/me"))).status, 404);
  assert.equal((await routes.GET(request("/backend/dev-tool/requests"))).status, 404, "the dev tool is off unless enabled");
});
