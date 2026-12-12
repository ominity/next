import assert from "node:assert/strict";
import { test } from "node:test";

import { createCmsClient } from "../dist/cms/index.js";
import { API, fakeChannelApi, hal, testConfig } from "./fixtures/channel-api.mjs";

const config = { url: testConfig.url, publishableKey: testConfig.publishableKey };

test("getPageByPath reads Channel API pages with the slug filter and the publishable key", async (t) => {
  const api = fakeChannelApi({});
  t.after(api.restore);
  const page = await createCmsClient({ config }).getPageByPath({ path: "/products/", locale: "nl-BE" });

  assert.equal(page, null);
  assert.equal(api.calls.length, 1);
  const { url, headers } = api.calls[0];
  assert.ok(url.href.startsWith(`${API}/cms/pages`));
  assert.equal(url.searchParams.get("filter[slug]"), "products");
  assert.equal(url.searchParams.has("path"), false);
  assert.equal(url.searchParams.get("include"), "content");
  assert.equal(headers.get("accept-language"), "nl");
  assert.equal(headers.get("ominity-key"), "pk_test_123");
  assert.equal(headers.get("x-channel-id"), null);
});

test("getPageByPath sends the root slug filter for the home page, and the preview token in a preview", async (t) => {
  const api = fakeChannelApi({ "GET cms/pages": () => hal({ _embedded: { pages: [] }, count: 0, _links: {} }) });
  t.after(api.restore);
  await createCmsClient({ config }).getPageByPath({ path: "/", preview: "prv_123" });
  assert.equal(api.calls[0].url.searchParams.get("filter[slug]"), "/");
  assert.equal(api.calls[0].headers.get("ominity-preview"), "prv_123");
});

test("resolveRoute asks the Channel API which resource a path belongs to", async (t) => {
  const api = fakeChannelApi({ "GET cms/routes/resolve": () => hal({ resource: "route", name: "product", locale: "en", parameters: { id: 6 } }) });
  t.after(api.restore);
  const route = await createCmsClient({ config }).resolveRoute({ path: "/en/products/pro" });
  assert.equal(api.calls[0].url.searchParams.get("path"), "/en/products/pro");
  assert.ok(route);
});

test("resolveRoute reads the route's slug, its alternates and the embedded page id", async (t) => {
  const api = fakeChannelApi({
    "GET cms/routes/resolve": () => hal({
      resource: "route",
      name: "page",
      locale: "nl",
      parameters: { id: 12, slug: "over-ons" },
      alternates: { en: { name: "page", locale: "en", parameters: { id: 12, slug: "about-us" } } },
      _embedded: { page: { resource: "page", id: 12 } },
    }),
  });
  t.after(api.restore);
  const route = await createCmsClient({ config }).resolveRoute({ path: "/nl/over-ons" });
  assert.equal(route.pageId, "12");
  assert.equal(route.path, "/over-ons");
  assert.deepEqual(route.translations, { en: "/about-us", nl: "/over-ons" });
});
