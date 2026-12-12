import assert from "node:assert/strict";
import { test } from "node:test";

import { fakeChannelApi, hal, testConfig } from "./fixtures/channel-api.mjs";
import { normalizeChannel, createRoutingConfig } from "../dist/cms/index.js";
import { commerceMoneyCurrency, commerceMoneyValue } from "../dist/commerce/index.js";
import {
  buildCmsSitemap,
  buildLocalizedResourceSitemap,
  buildSitemapXml,
} from "../dist/seo/index.js";
import { createOminitySiteSupport } from "../dist/next/index.js";

test("money helpers read SDK amounts without re-modelling them", () => {
  assert.equal(commerceMoneyValue({ value: "108.25", currency: "usd" }), 108.25);
  assert.equal(commerceMoneyValue(undefined), 0);
  assert.equal(commerceMoneyCurrency({ value: "1.00", currency: "usd" }), "USD");
});

test("channel normalization accepts numeric SDK channel and language ids", () => {
  const channel = normalizeChannel({
    id: 12,
    identifier: "web",
    name: "Website",
    languages: [{ id: 34, code: "nl-BE", name: "Nederlands", isActive: true }],
  });

  assert.equal(channel.id, "12");
  assert.equal(channel.languages[0]?.id, "34");
  assert.equal(channel.languages[0]?.code, "nl-BE");
});

test("site support uses the channel's languages as the locale source of truth", async (t) => {
  const list = (key, items) => () => hal({ _embedded: { [key]: items }, count: items.length, _links: {} });
  const api = fakeChannelApi({
    "GET channel": () => hal({ resource: "channel", id: 12, identifier: "web", name: "Website", domains: [] }),
    "GET channel/languages": list("languages", [
      { resource: "language", code: "nl-BE", name: "Nederlands", isDefault: true },
      { resource: "language", code: "en", name: "English", isDefault: false },
    ]),
    "GET channel/countries": list("countries", [{ resource: "country", code: "BE", name: "Belgium", currency: "EUR", language: "nl" }]),
    "GET channel/currencies": list("currencies", [{ resource: "currency", code: "EUR", name: "Euro", isDefault: true }]),
  });
  t.after(api.restore);

  const support = createOminitySiteSupport({
    getConfig: () => ({
      url: testConfig.url,
      publishableKey: testConfig.publishableKey,
      localeSegmentStrategy: "language",
      canonicalRedirectPolicy: "if-not-canonical",
      stringLinkStrategy: "passthrough",
      trailingSlash: false,
      basePath: "",
    }),
  });

  const locales = await support.getSupportedLocales();
  assert.deepEqual(locales.map((locale) => locale.code), ["nl-BE", "en"]);
  assert.equal(locales.find((locale) => locale.code === "nl-BE")?.default, true);

  const channelContext = await support.getChannelContext();
  assert.deepEqual(channelContext.countries, ["BE"]);
  assert.equal(channelContext.defaultCountry, "BE");

  const channel = await support.getDevToolChannelInfo();
  assert.equal(channel.id, "12");
  assert.equal(channel.name, "Website");
  assert.equal(channel.source, "detected");
  assert.equal(channel.defaultLocale, "nl-BE");
  assert.deepEqual(channel.locales.map((locale) => locale.code), ["nl-BE", "en"]);
  assert.deepEqual(
    [...new Set(api.calls.map((call) => call.path))].sort(),
    ["channel", "channel/countries", "channel/currencies", "channel/languages"],
    "the channel is the only locale source",
  );
  assert.equal(api.calls.length, 4, "fetched once");
  assert.ok(api.calls.every((call) => call.headers.get("ominity-key") === "pk_test_123"));
});

test("CMS sitemap emits the configured channel locales and shared XML", () => {
  const routing = createRoutingConfig({
    defaultLocale: "en",
    locales: [
      { code: "en", language: "en", default: true },
      { code: "nl", language: "nl" },
    ],
    localeSegmentStrategy: "language",
  });
  const entries = buildCmsSitemap({
    baseUrl: "https://example.com",
    routing,
    locales: ["en", "nl"],
    routes: [{
      id: "route-contact",
      pageId: "page-contact",
      locale: "en",
      path: "/contact",
      slug: "contact",
      canonicalPath: "/contact",
      translations: { en: "/contact", nl: "/contacteer-ons" },
    }],
  });

  assert.deepEqual(entries.map((entry) => entry.url), [
    "https://example.com/en/contact",
    "https://example.com/nl/contacteer-ons",
  ]);
  assert.match(buildSitemapXml(entries), /hreflang="nl"/);
  assert.match(buildSitemapXml(entries), /https:\/\/example\.com\/nl\/contacteer-ons/);
});

test("localized SDK resources are grouped into sitemap alternates", async () => {
  const entries = await buildLocalizedResourceSitemap({
    baseUrl: "https://example.com",
    locales: ["en", "nl"],
    async loadResources(locale) {
      return [{ id: "entry-1", slug: locale === "nl" ? "werk" : "work" }];
    },
    resolveGroupKey: (resource) => resource.id,
    resolvePath: (resource, locale) => `/${locale}/${resource.slug}`,
  });

  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0]?.alternates.languages, {
    en: "https://example.com/en/work",
    nl: "https://example.com/nl/werk",
  });
});
