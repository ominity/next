import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseOminityCartCookie,
  parseOminityOrdersCookie,
  readOminityCart,
  rememberedOrderToken,
  serializeOminityCartCookie,
  serializeOminityOrdersCookie,
} from "../dist/commerce/index.js";

test("the cart cookie holds the cart id and its token, and refuses anything else", () => {
  assert.deepEqual(parseOminityCartCookie(serializeOminityCartCookie({ id: "cart_1", token: "ct_abc-1" })), { id: "cart_1", token: "ct_abc-1" });
  for (const bad of [undefined, null, "", "cart_1", "cart_1:", ":tok", "a:b:c", "a b:tok", "a:<script>"]) {
    assert.equal(parseOminityCartCookie(bad), null, String(bad));
  }
  const cookies = { get: (name) => (name === "ominity_cart" ? { value: "c9:t9" } : undefined) };
  assert.deepEqual(readOminityCart(cookies), { id: "c9", token: "t9" });
});

test("placed orders keep their cart token, newest first and at most five", () => {
  let value = "";
  for (let i = 1; i <= 7; i += 1) {
    value = serializeOminityOrdersCookie(parseOminityOrdersCookie(value), { id: String(i), token: `t${i}` });
  }
  const orders = parseOminityOrdersCookie(value);
  assert.deepEqual(orders.map((order) => order.id), ["7", "6", "5", "4", "3"]);
  assert.equal(rememberedOrderToken(orders, 6), "t6");
  assert.equal(rememberedOrderToken(orders, 1), undefined);
  // Adding an order again moves it to the front without a duplicate.
  assert.deepEqual(parseOminityOrdersCookie(serializeOminityOrdersCookie(orders, { id: "4", token: "t4" })).map((o) => o.id), ["4", "7", "6", "5", "3"]);
});
