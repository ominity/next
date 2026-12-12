import assert from "node:assert/strict";
import { test } from "node:test";

import { resolvePriceFromPriceMap } from "../dist/commerce/pricing.js";

test("resolvePriceFromPriceMap prefers selected currency", () => {
  const resolved = resolvePriceFromPriceMap({
    prices: {
      eur: "10.50",
      USD: 12,
    },
    preferredCurrency: "USD",
  });

  assert.deepEqual(resolved, {
    currency: "USD",
    value: "12",
  });
});

test("resolvePriceFromPriceMap respects allowed currencies and fallback", () => {
  const resolved = resolvePriceFromPriceMap({
    prices: {
      EUR: 10,
      GBP: 8,
    },
    preferredCurrency: "USD",
    allowedCurrencies: ["GBP"],
    fallbackCurrency: "EUR",
  });

  assert.deepEqual(resolved, {
    currency: "GBP",
    value: "8",
  });
});

test("resolvePriceFromPriceMap handles nested amount objects", () => {
  const resolved = resolvePriceFromPriceMap({
    prices: {
      EUR: { amount: "15.25" },
      USD: { value: 16.5 },
    },
    preferredCurrency: "EUR",
  });

  assert.deepEqual(resolved, {
    currency: "EUR",
    value: "15.25",
  });
});

test("the Channel API's offer terms give the visitor's price, before any legacy price map", async () => {
  const { offerTermsPrice, resolveCommerceProductPrice } = await import("../dist/commerce/index.js");
  const offer = (id, terms, extra = {}) => ({ resource: "product_offer", id, productId: 6, quantity: 1, isDefault: false, terms, ...extra });
  const priced = offer(1, { currency: "EUR", display: "gross", total: { state: "from", amount: "12.10", currency: "EUR" } });
  assert.deepEqual(offerTermsPrice(priced), { value: "12.10", currency: "EUR" });
  assert.equal(offerTermsPrice(offer(2, { total: { state: "quote_required" } })), null);
  assert.equal(offerTermsPrice(offer(3, null)), null);
  assert.deepEqual(
    resolveCommerceProductPrice({ offers: [offer(4, null, { prices: { EUR: { amount: 9 } } }), { ...priced, isDefault: true }] }),
    { value: "12.10", currency: "EUR" },
    "the default offer wins",
  );
});
