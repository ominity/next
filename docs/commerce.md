# Commerce

The cart and checkout run **in the browser, straight against the Channel API** with the publishable key. Nothing of
your own server is involved for an anonymous shopper; a signed-in shopper's cart calls go through the
`/api/ominity/*` proxy so they carry the user's token.

## Setup

`OminityProvider` includes the cart. Its options:

```tsx
<OminityProvider cart={{ country: "BE" }}>{children}</OminityProvider>
```

| Option | Default | What |
|---|---|---|
| `cart.country` | the channel's first country | the country of a new cart |
| `cart.cookieName` | `ominity_cart` | where the cart is kept |
| `cart.ordersCookieName` | `ominity_orders` | where orders placed in this browser are kept |

## The cart token

`POST commerce/carts` answers the cart with its token once. The provider keeps `<cartId>:<token>` in the
`ominity_cart` cookie (readable by the site's server too: `readOminityCart(await cookies())` from
`@ominity/next/commerce`) and sends the token as `Ominity-Cart-Token` on every cart call. A cart that is gone (404,
401, 403, 410) or no longer open is forgotten, and the next add starts a new one.

After checkout the order and the cart's token are remembered in `ominity_orders` (the last five), so the payment and
thank-you pages can read the order and its payments without a sign-in.

## `useCart`

```tsx
const cart = useCart();

await cart.add(product, 1);               // creates the cart on the first add
await cart.setQuantity(item.id, 3);
await cart.remove(item.id);
await cart.applyPromotionCode("WELCOME");
```

| Member | What |
|---|---|
| `cart`, `items`, `count`, `promotionCodes` | the cart (`Cart`, `CartItem` of the SDK); `cart` is null until the first add |
| `ready`, `pending`, `error` | state |
| `add(product \| productId, quantity?, offerId?)` | adds an item |
| `setQuantity(itemId, quantity)`, `remove(itemId)` | item ids are numbers |
| `update(fields)`, `setCountry(country)` | cart fields |
| `applyPromotionCode(code)`, `removePromotionCode(code)` | |
| `clear()`, `refresh()` | forget or reload the cart |
| `cartClient()` | the `ChannelClient` for this cart (with its token) |
| `orderToken(orderId)`, `orderClient(orderId)` | read an order placed in this browser |

A failed change rejects, keeps the error in `error` and reloads the cart, so the screen shows what Ominity has.

### Promotion codes

Ominity drops codes it does not accept instead of refusing them. `applyPromotionCode` compares the codes on the
answer and rejects with `promotion_code_not_applied` (status 422) when the code was dropped; codes applied before stay.

## `useWishlist`

A wishlist in `localStorage` (`ominity:wishlist`): `items`, `has(productId)`, `add`, `remove`, `toggle`, `clear`.

## `useCheckout`

```tsx
const checkout = useCheckout();

await checkout.selectShippingMethod(methodId);
const order = await checkout.placeOrder({ email, notes });
const payment = await checkout.pay(order.id, {
  paymentMethodId,
  issuerId,
  redirectUrl: `${location.origin}/checkout/thanks?order=${order.id}`,
});
location.assign(payment._links?.checkout?.href ?? `/checkout/thanks?order=${order.id}`);
```

| Member | What |
|---|---|
| `shippingRequired`, `shippingMethods`, `selectShippingMethod(id)` | `GET commerce/carts/{cart}/shipping-methods` |
| `paymentMethods`, `issuers(paymentMethodId)` | `GET commerce/payment-methods`, `.../{method}/issuers` |
| `methodsLoading` | |
| `placeOrder(input)` | `POST commerce/carts/{cart}/checkout` |
| `order`, `checkoutPending`, `checkoutError` | |
| `pay(orderId, { paymentMethodId, issuerId?, redirectUrl })` | `POST commerce/orders/{order}/payments` |
| `getOrder(orderId)`, `listPayments(orderId)` | for the payment and thank-you pages |

`placeOrder` sends one `Idempotency-Key` per cart and retries a failed connection twice with it, so a checkout that
reached Ominity is never placed twice. When Ominity refuses the checkout (a 4xx answer) the next attempt gets a new key. Each `pay` call sends a fresh key.

## Catalog data

Products, categories and offers come from the Channel API with the publishable key: on the server with
`createOminityServerClient()`, in the browser with `useOminityPublicSdk()` or `useOminitySdkQuery(..., { client: "public" })`.

```ts
const products = await client.commerce.products.list({ include: "offers", limit: 24 });
const price = resolveCommerceProductPrice({ offers: products.items[0].offers ?? [] });
```

`@ominity/next/commerce` also exports:

- `resolveCommerceProductPrice` and `resolvePriceFromPriceMap` for picking the offer price;
- `findCommerceRouteForLocale`, `commerceProductRouteSegment` and related routing helpers;
- `commerceMoneyValue` and `commerceMoneyCurrency`;
- commerce events: `addCommerceEventListener`, `emitCommerceEvent` and the `CommerceEventName` union. The hooks emit
  `cart_item_added`, `cart_item_removed`, `cart_item_quantity_updated`, `promotion_code_applied`,
  `promotion_code_removed`, `wishlist_item_added`, `wishlist_item_removed` and `checkout_completed`; pages can emit
  `product_viewed`, `cart_viewed`, `checkout_started` and the order events themselves.
