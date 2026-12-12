/**
 * Where the browser keeps its cart: the cart id and its cart token (`Ominity-Cart-Token`) in a first-party cookie
 * the app can read (not HttpOnly), so server components can render the cart too. Orders placed from a cart keep
 * their token in a second cookie, so the payment and thank-you pages can read them.
 *
 * Why a cookie and not `localStorage`: the server can read it (server-rendered cart and order pages), it is scoped to
 * the site, and it expires on its own. Like `localStorage` it is readable by the page's scripts; the cart token only
 * reaches the cart and its orders, never the account.
 */

export const DEFAULT_OMINITY_CART_COOKIE = "ominity_cart";
export const DEFAULT_OMINITY_ORDERS_COOKIE = "ominity_orders";
export const DEFAULT_OMINITY_CART_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
/** Orders kept for their payment and thank-you pages. */
const MAX_REMEMBERED_ORDERS = 5;

export interface OminityStoredCart {
  readonly id: string;
  readonly token: string;
}

export interface OminityStoredOrder {
  readonly id: string;
  readonly token: string;
}

const PART = /^[A-Za-z0-9_\-]+$/;

/** `<cartId>:<cartToken>` → the cart; null when the value is missing or malformed. */
export function parseOminityCartCookie(value: string | null | undefined): OminityStoredCart | null {
  if (typeof value !== "string") return null;
  const [id, token, extra] = value.split(":");
  if (!id || !token || extra !== undefined || !PART.test(id) || !PART.test(token)) return null;
  return { id, token };
}

export function serializeOminityCartCookie(cart: OminityStoredCart): string {
  return `${cart.id}:${cart.token}`;
}

/** `<orderId>:<token>|…` → the remembered orders, newest first. */
export function parseOminityOrdersCookie(value: string | null | undefined): ReadonlyArray<OminityStoredOrder> {
  if (typeof value !== "string" || value === "") return [];
  return value.split("|").map((entry) => parseOminityCartCookie(entry)).filter((entry): entry is OminityStoredOrder => entry !== null);
}

/** Adds an order to the remembered ones (newest first, at most five). */
export function serializeOminityOrdersCookie(orders: ReadonlyArray<OminityStoredOrder>, added?: OminityStoredOrder): string {
  const list = added ? [added, ...orders.filter((order) => order.id !== added.id)] : [...orders];
  return list.slice(0, MAX_REMEMBERED_ORDERS).map((order) => serializeOminityCartCookie(order)).join("|");
}

/** The cart token of an order placed in this browser, if it is remembered. */
export function rememberedOrderToken(orders: ReadonlyArray<OminityStoredOrder>, orderId: string | number): string | undefined {
  return orders.find((order) => order.id === String(orderId))?.token;
}

interface CookieReader {
  get(name: string): { readonly value: string } | undefined;
}

/** The browser's cart in a server component: `readOminityCart(await cookies())`. */
export function readOminityCart(cookies: CookieReader, name = DEFAULT_OMINITY_CART_COOKIE): OminityStoredCart | null {
  return parseOminityCartCookie(cookies.get(name)?.value);
}

/** The orders placed in this browser, in a server component: `readOminityOrders(await cookies())`. */
export function readOminityOrders(cookies: CookieReader, name = DEFAULT_OMINITY_ORDERS_COOKIE): ReadonlyArray<OminityStoredOrder> {
  return parseOminityOrdersCookie(cookies.get(name)?.value);
}
