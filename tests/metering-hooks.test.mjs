import assert from "node:assert/strict";
import { test } from "node:test";

import { Window } from "happy-dom";

const window = new Window({ url: "https://store.example.com/" });
globalThis.window = window;
globalThis.document = window.document;
globalThis.CustomEvent = window.CustomEvent;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const {
  OminityProvider,
  useAutoTopUps,
  useCredit,
  useCreditEntries,
  useSpendingLimits,
  useSubscriptionUsage,
  useTopUps,
  useUsage,
} = await import("../dist/react/index.js");

const config = { url: "https://ominity.test", publishableKey: "pk_test" };
const user = { resource: "account", id: 7, firstName: "Jamie", email: "jamie@example.com" };
const METERING = "extensions/metering/customers/42";
const limit = {
  resource: "meteringSpendingLimit", id: 3, customerId: 42, subscriptionId: null, scope: "account", currency: "EUR",
  amount: "200.00", warnAt: 80, onReach: "stop", spent: "61.20", measuredAt: "2026-12-20T10:00:00Z", warned: false, reached: false,
};
const hal = (key, items) => ({ _embedded: { [key]: items }, count: items.length, _links: {} });

/** A signed-in user acting for customer 42 with the given permissions; `metering: false` is an installation without the module. */
function routes({ permissions, metering = true, currencies = ["EUR", "USD"] }) {
  const calls = [];
  const state = { limits: [limit] };
  globalThis.fetch = async (input, init = {}) => {
    const href = input instanceof Request ? input.url : String(input);
    const request = input instanceof Request ? input : new Request(href.startsWith("/") ? `https://store.example.com${href}` : href, init);
    const url = request.url.replace("https://store.example.com", "").replace(/^\/api\/ominity\//, "");
    const text = request.method === "GET" ? "" : await request.text();
    const body = text ? JSON.parse(text) : undefined;
    const method = request.method;
    calls.push({ method, url, body, headers: request.headers });
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/hal+json" } });
    const notFound = () => json({ status: 404, code: "not_found", title: "Not Found", detail: "Not found" }, 404);

    if (url === "https://ominity.test/api/channel/v1/channel/currencies") {
      return json(hal("currencies", [{ resource: "currency", code: "usd", isDefault: false }, { resource: "currency", code: "eur", isDefault: true }]));
    }
    if (url === "/api/auth/me") return json({ status: "authenticated", user, expiresAt: "2030-01-01T00:00:00Z" });
    if (url.startsWith("account/customers")) {
      return json(hal("customers", [{ resource: "customer", id: 42, name: "Northwind Supplies BV", membership: { isOwner: false, permissions } }]));
    }
    if (url === "commerce/customers/42/credit") {
      return json({ resource: "credit", billingAccountId: 5, balances: [{ currency: "EUR", balance: "40.00", held: "5.00", available: "35.00", deficit: "0" }] });
    }
    if (url.startsWith("commerce/customers/42/credit/entries")) {
      return json(hal("creditEntries", [{ resource: "creditEntry", id: 1, currency: "EUR", type: "purchase", amount: "40.00", balanceAfter: "40.00" }]));
    }
    if (!metering || !url.startsWith(METERING)) return notFound();

    const path = url.slice(METERING.length);
    if (path === "/usage") {
      return json({
        resource: "customerUsage", customerId: 42, asOf: "2026-12-20T10:00:00Z", currencies,
        subscriptions: [{ subscriptionId: 9, periodId: 1, from: "2026-12-01T00:00:00Z", until: "2027-01-01T00:00:00Z", currency: "EUR", estimatedAmount: "61.20", forecastAmount: "98.00" }],
        totals: [{ currency: "EUR", estimatedAmount: "61.20", forecastAmount: "98.00" }],
        spendingLimits: state.limits,
      });
    }
    if (path === "/subscriptions/9/usage") return json({ resource: "subscriptionUsage", subscriptionId: 9, current: null, periods: [] });
    if (path === "/subscriptions/9/entitlements") {
      return json({ resource: "subscriptionEntitlements", subscriptionId: 9, features: [{ feature: "api_calls", type: "metered", allowed: true, limit: "10000", used: "2500", remaining: "7500" }] });
    }
    if (path === "/subscriptions/9/grants") return json(hal("grants", []));
    if (path === "/spending-limits" && method === "GET") return json(hal("spendingLimits", state.limits));
    if (path === "/spending-limits" && method === "POST") {
      const created = { ...limit, id: 4, ...body, scope: body.subscriptionId ? "subscription" : "account", spent: null };
      state.limits = [...state.limits, created];
      return json(created, 201);
    }
    if (path === "/spending-limits/3" && method === "PATCH") {
      state.limits = state.limits.map((entry) => entry.id === 3 ? { ...entry, ...body } : entry);
      return json(state.limits.find((entry) => entry.id === 3));
    }
    if (path === "/spending-limits/3" && method === "DELETE") {
      state.limits = state.limits.filter((entry) => entry.id !== 3);
      return new Response(null, { status: 204 });
    }
    if (path.startsWith("/top-ups") && method === "GET") return json(hal("topUps", []));
    if (path === "/top-ups" && method === "POST") {
      return json({ resource: "meteringTopUp", id: 11, customerId: 42, amount: body.amount, currency: body.currency, status: "pending", orderId: 501 }, 201);
    }
    if (path === "/auto-top-ups") return json(hal("autoTopUps", [{ resource: "meteringAutoTopUp", currency: "EUR", enabled: false }]));
    if (path === "/auto-top-up" && method === "PUT") return json({ resource: "meteringAutoTopUp", id: 2, ...body });
    return notFound();
  };
  return calls;
}

async function render(hook) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const result = { current: undefined };
  function Probe() {
    result.current = hook();
    return null;
  }
  await act(async () => {
    root.render(React.createElement(OminityProvider, { config }, React.createElement(Probe)));
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  return { result, unmount: () => act(async () => root.unmount()) };
}

const everything = [
  "commerce.subscriptions.view", "commerce.invoices.view", "commerce.payments.manage", "commerce.orders.place",
  "commerce.mandates.view", "commerce.mandates.manage",
];

test("usage, a subscription's entitlements and the credit balance load for the active customer", async () => {
  const calls = routes({ permissions: everything });
  const { result, unmount } = await render(() => ({
    usage: useUsage(),
    subscription: useSubscriptionUsage(9),
    credit: useCredit(),
    entries: useCreditEntries({ currency: "EUR" }),
  }));

  assert.equal(result.current.usage.available, true);
  assert.equal(result.current.usage.usage.totals[0].forecastAmount, "98.00");
  assert.deepEqual(result.current.usage.currencies, ["EUR", "USD"], "the currencies the customer uses");
  assert.equal(calls.some((call) => call.url.endsWith("channel/currencies")), false, "the channel is only asked when the customer uses none");
  assert.equal(result.current.subscription.entitlements[0].used, "2500");
  assert.deepEqual(result.current.subscription.grants, []);
  assert.equal(result.current.credit.balances[0].available, "35.00");
  assert.equal(result.current.entries.items[0].type, "purchase");
  const usageCall = calls.find((call) => call.url === `${METERING}/usage`);
  assert.equal(usageCall.headers.get("ominity-customer"), "42", "the calls act for the active customer");
  assert.ok(calls.some((call) => call.url.startsWith("commerce/customers/42/credit/entries") && call.url.includes("currency")));
  await unmount();
});

test("spending limits are set, changed and removed, and the list follows", async () => {
  const calls = routes({ permissions: everything });
  const { result, unmount } = await render(() => useSpendingLimits());
  assert.equal(result.current.canManage, true);
  assert.equal(result.current.spendingLimits.length, 1);

  await act(async () => {
    await result.current.create({ subscriptionId: 9, currency: "EUR", amount: "50.00", warnAt: 75, onReach: "notify" });
  });
  assert.deepEqual(calls.find((call) => call.method === "POST").body, { subscriptionId: 9, currency: "EUR", amount: "50.00", warnAt: 75, onReach: "notify" });
  assert.equal(result.current.spendingLimits.length, 2);

  await act(async () => {
    await result.current.update(3, { amount: "300.00", warnAt: null });
  });
  assert.equal(result.current.spendingLimits.find((entry) => entry.id === 3).amount, "300.00");

  await act(async () => {
    await result.current.remove(3);
  });
  assert.deepEqual(result.current.spendingLimits.map((entry) => entry.id), [4]);
  await unmount();
});

test("buying credit returns the order to pay, and automatic top-up is saved", async () => {
  const calls = routes({ permissions: everything });
  const { result, unmount } = await render(() => ({ topUps: useTopUps(), auto: useAutoTopUps() }));
  assert.equal(result.current.topUps.canBuy, true);
  assert.equal(result.current.auto.autoTopUps[0].enabled, false);

  let topUp;
  await act(async () => {
    topUp = await result.current.topUps.buy({ amount: "50.00", currency: "EUR" });
  });
  assert.equal(topUp.orderId, 501);

  await act(async () => {
    await result.current.auto.save({ currency: "EUR", enabled: true, below: "10.00", amount: "50.00", monthlyLimit: "200.00" });
  });
  const saved = calls.find((call) => call.url === `${METERING}/auto-top-up`);
  assert.equal(saved.method, "PUT");
  assert.equal(saved.body.monthlyLimit, "200.00");
  await unmount();
});

test("without the Metering module the sections report unavailable instead of an error", async () => {
  routes({ permissions: everything, metering: false });
  const { result, unmount } = await render(() => ({ usage: useUsage(), limits: useSpendingLimits(), topUps: useTopUps(), credit: useCredit() }));
  assert.equal(result.current.usage.ready, true);
  assert.equal(result.current.usage.available, false);
  assert.equal(result.current.usage.error, null);
  assert.equal(result.current.limits.available, false);
  assert.equal(result.current.topUps.available, false);
  assert.equal(result.current.topUps.error, null);
  assert.equal(result.current.credit.balances.length, 1, "credit is part of every installation");
  assert.deepEqual(result.current.usage.currencies, ["EUR"], "the channel's default currency");
  await unmount();
});

test("nothing is loaded without the permission", async () => {
  const calls = routes({ permissions: ["commerce.subscriptions.view"] });
  const { result, unmount } = await render(() => ({ limits: useSpendingLimits(), topUps: useTopUps(), auto: useAutoTopUps() }));
  assert.equal(result.current.limits.canManage, false);
  assert.equal(result.current.topUps.canBuy, false);
  assert.equal(result.current.auto.canManage, false);
  assert.equal(calls.some((call) => call.url.startsWith(METERING)), false);
  await unmount();
});

test("a customer that uses no currency yet gets the channel's default currency", async () => {
  routes({ permissions: everything, currencies: [] });
  const { result, unmount } = await render(() => useUsage());
  assert.equal(result.current.available, true);
  assert.deepEqual(result.current.currencies, ["EUR"]);
  await unmount();
});
