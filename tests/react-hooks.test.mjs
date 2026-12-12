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
const { OminityProvider, useAuth, useCart, useCheckout, useWishlist } = await import("../dist/react/index.js");
const { addCommerceEventListener } = await import("../dist/commerce/index.js");

const API = "https://ominity.test/api/channel/v1";
const config = { url: "https://ominity.test", publishableKey: "pk_test" };
const amount = (value) => ({ value, currency: "EUR" });
const user = { resource: "account", id: 7, firstName: "Jamie", email: "jamie@example.com" };
const item = { resource: "cart_item", id: 11, productId: 6, quantity: 2, totalAmount: amount("20.00") };
const cart = (quantity, codes = []) => ({
  resource: "cart", id: "cart_1", status: "active", totalQuantity: quantity, promotionCodes: codes, isShippingRequired: true,
  items: quantity ? [{ ...item, quantity }] : [],
  subtotalAmount: amount("20.00"), discountAmount: amount(codes.length ? "2.00" : "0.00"), totalAmount: amount("18.00"),
  currency: "EUR", country: "BE",
});
const product = { resource: "product", id: 6, sku: "PRO", title: "Pro", offers: [] };

function routes() {
  const calls = [];
  const state = { quantity: 0, codes: [] };
  window.document.cookie = "ominity_cart=; Max-Age=0; Path=/";
  globalThis.fetch = async (input, init = {}) => {
    const href = input instanceof Request ? input.url : String(input);
    const request = input instanceof Request ? input : new Request(href.startsWith("/") ? `https://store.example.com${href}` : href, init);
    const url = request.url.startsWith(API) ? request.url.slice(API.length + 1) : request.url.replace("https://store.example.com", "");
    const text = request.method === "GET" ? "" : await request.text();
    const body = text ? JSON.parse(text) : undefined;
    const method = request.method;
    calls.push({ method, url, body, headers: request.headers });
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/hal+json" } });

    if (url === "/api/auth/me") return json({ status: "anonymous" });
    if (url === "/api/auth/login") return json({ status: "mfa_required", methods: ["authenticator"], email: "jamie@example.com" });
    if (url === "/api/auth/mfa/verify") return json({ status: "authenticated", user, expiresAt: "2030-01-01T00:00:00Z" });
    if (url.startsWith("/api/ominity/account/customers")) return json({ _embedded: { customers: [] }, count: 0, _links: {} });
    if (url === "channel/countries") return json({ _embedded: { countries: [{ code: "BE", name: "Belgium" }] }, count: 1, _links: {} });
    if (url === "commerce/carts" && method === "POST") {
      state.quantity += body.items[0].quantity;
      return json({ ...cart(state.quantity), token: "ct_secret" }, 201);
    }
    if (url === "commerce/carts/cart_1" && method === "PATCH") {
      // Like Ominity, unknown codes are dropped rather than refused.
      state.codes = (body.promotionCodes ?? state.codes).filter((code) => code === "WELCOME");
      return json(cart(state.quantity, state.codes));
    }
    if (url.startsWith("commerce/carts/cart_1") && method === "GET" && !url.includes("shipping")) return json(cart(state.quantity, state.codes));
    if (url === "commerce/carts/cart_1/items/11" && method === "DELETE") {
      // The change reached Ominity, but the response failed.
      state.quantity = 0;
      return json({ status: 502, code: "bad_gateway", title: "Bad Gateway", detail: "The request could not be completed." }, 502);
    }
    if (url === "commerce/carts/cart_1/shipping-methods") return json({ _embedded: { shipping_methods: [] }, count: 0, _links: {} });
    if (url === "commerce/payment-methods") return json({ _embedded: { payment_methods: [] }, count: 0, _links: {} });
    if (url === "commerce/carts/cart_1/checkout") {
      state.quantity = 0;
      return json({ resource: "order", id: 501, number: "ORD-501", totalAmount: amount("18.00") }, 201);
    }
    return json({ status: 404, code: "not_found", title: "Not Found", detail: "Not found" }, 404);
  };
  return calls;
}

async function render({ strict = false } = {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const result = { current: undefined };
  function Probe() {
    result.current = { auth: useAuth(), cart: useCart(), checkout: useCheckout(), wishlist: useWishlist() };
    return null;
  }
  await act(async () => {
    const tree = React.createElement(OminityProvider, { config }, React.createElement(Probe));
    root.render(strict ? React.createElement(React.StrictMode, null, tree) : tree);
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return { result, unmount: () => act(async () => root.unmount()) };
}

test("useAuth signs in through the MFA challenge and exposes the SDK user", async () => {
  routes();
  const { result, unmount } = await render();
  assert.equal(result.current.auth.status, "anonymous");

  let state;
  await act(async () => {
    state = await result.current.auth.signIn({ email: "jamie@example.com", password: "pw" });
  });
  assert.equal(state.status, "mfa_required");
  assert.equal(result.current.auth.status, "mfa_required");
  assert.equal(result.current.auth.user, null, "nobody is signed in until the second factor");
  assert.deepEqual(result.current.auth.mfaMethods, ["authenticator"]);

  await act(async () => {
    await result.current.auth.verifyMfa("authenticator", "123456");
  });
  assert.equal(result.current.auth.status, "authenticated");
  assert.deepEqual(result.current.auth.user, user);
  await unmount();
});

test("useCart and useCheckout keep one cart, apply promotion codes and place the order", async () => {
  const calls = routes();
  const events = [];
  const stop = addCommerceEventListener((event) => events.push(event.name));
  const { result, unmount } = await render();
  assert.equal(result.current.cart.cart, null);

  await act(async () => {
    await result.current.cart.add(product, 2);
  });
  assert.equal(result.current.cart.count, 2);
  assert.equal(result.current.checkout.count, 2, "useCheckout sees the same cart");
  const created = calls.find((call) => call.url === "commerce/carts");
  assert.deepEqual(created.body, { country: "BE", items: [{ productId: 6, quantity: 2 }] }, "the cart starts in the channel's first country");
  assert.equal(created.headers.get("ominity-key"), "pk_test");
  assert.match(document.cookie, /ominity_cart=cart_1(:|%3A)ct_secret/, "the cart token is kept in the browser");

  await act(async () => {
    await result.current.cart.applyPromotionCode(" WELCOME ");
  });
  assert.deepEqual(result.current.cart.promotionCodes, ["WELCOME"]);

  await act(async () => {
    await assert.rejects(result.current.cart.applyPromotionCode("NOPE"), { code: "promotion_code_not_applied", status: 422 });
  });
  assert.deepEqual(result.current.cart.promotionCodes, ["WELCOME"], "a refused code leaves the applied ones in place");
  assert.equal(result.current.cart.error.code, "promotion_code_not_applied");
  assert.equal(result.current.cart.cart.discountAmount.value, "2.00");

  let order;
  await act(async () => {
    order = await result.current.checkout.placeOrder({ notes: "Ring twice" });
  });
  assert.equal(order.id, 501);
  const checkout = calls.find((call) => call.url === "commerce/carts/cart_1/checkout");
  assert.deepEqual(checkout.body, { notes: "Ring twice" });
  assert.equal(checkout.headers.get("ominity-cart-token"), "ct_secret");
  assert.ok(checkout.headers.get("idempotency-key"), "checkout is idempotent");
  assert.equal(result.current.cart.cart, null, "a new cart starts after the order");
  assert.equal(result.current.checkout.order.number, "ORD-501");
  assert.deepEqual(events, ["cart_item_added", "promotion_code_applied", "checkout_completed"]);

  await act(async () => result.current.wishlist.toggle(product));
  assert.equal(result.current.wishlist.has(6), true);
  assert.equal(JSON.parse(window.localStorage.getItem("ominity:wishlist"))[0].id, 6);
  stop();
  await unmount();
});

test("the provider settles under StrictMode, which remounts effects in development", async () => {
  const calls = routes();
  window.localStorage.setItem("ominity:wishlist", JSON.stringify([product]));
  const { result, unmount } = await render({ strict: true });
  assert.equal(result.current.auth.ready, true);
  assert.equal(result.current.cart.ready, true);
  assert.equal(calls.some((call) => call.url.startsWith("commerce/carts")), false, "no cart is created before the first item");
  assert.equal(result.current.wishlist.has(6), true, "the stored wishlist survives the remount");
  assert.equal(JSON.parse(window.localStorage.getItem("ominity:wishlist")).length, 1);
  await unmount();
});

test("a failed cart change rejects, keeps the error and reloads the cart", async () => {
  routes();
  const { result, unmount } = await render();
  await act(async () => {
    await result.current.cart.add(product, 2);
  });
  assert.equal(result.current.cart.items.length, 1);

  await act(async () => {
    await assert.rejects(result.current.cart.remove(11), { status: 502 });
  });
  assert.equal(result.current.cart.error.status, 502);
  assert.deepEqual(result.current.cart.items, [], "the item is not left on screen to be removed a second time");
  await unmount();
});

test("a refused checkout gets a new idempotency key on the next attempt", async () => {
  const calls = routes();
  const original = globalThis.fetch;
  let refuse = true;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/commerce/carts/cart_1/checkout") && refuse) {
      refuse = false;
      calls.push({ url: "commerce/carts/cart_1/checkout", headers: new Headers((input instanceof Request ? input.headers : init?.headers) ?? {}) });
      return new Response(JSON.stringify({ status: 422, code: "validation_failed", title: "Unprocessable", detail: "Email is required." }), { status: 422, headers: { "Content-Type": "application/problem+json" } });
    }
    return original(input, init);
  };
  const { result, unmount } = await render();
  await act(async () => {
    await result.current.cart.add(product, 1);
  });
  await act(async () => {
    await assert.rejects(result.current.checkout.placeOrder({}), { status: 422 });
  });
  await act(async () => {
    await result.current.checkout.placeOrder({ email: "jamie@example.com" });
  });
  const keys = calls.filter((call) => call.url === "commerce/carts/cart_1/checkout").map((call) => call.headers.get("idempotency-key"));
  assert.equal(keys.length, 2);
  assert.ok(keys[0] && keys[1]);
  assert.notEqual(keys[0], keys[1]);
  await unmount();
});
