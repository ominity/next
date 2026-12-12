"use client";

import type { Cart, CartInput, CartItem, ChannelClient, Product } from "@ominity/api-typescript/channel";
import { OminityApiError } from "@ominity/api-typescript/channel";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { OminityActionError } from "../actions/client.js";
import {
  DEFAULT_OMINITY_CART_COOKIE,
  DEFAULT_OMINITY_CART_MAX_AGE_SECONDS,
  DEFAULT_OMINITY_ORDERS_COOKIE,
  parseOminityCartCookie,
  parseOminityOrdersCookie,
  rememberedOrderToken,
  serializeOminityCartCookie,
  serializeOminityOrdersCookie,
  type OminityStoredCart,
  type OminityStoredOrder,
} from "../commerce/cart-storage.js";
import { emitCommerceEvent } from "../commerce/events.js";
import { commerceMoneyCurrency, commerceMoneyValue } from "../commerce/model-helpers.js";
import { resolveCommerceProductPrice } from "../commerce/pricing.js";
import { toOminitySdkError } from "../sdk/errors.js";
import { useOminityClients } from "../sdk/react.js";
import { useAuth } from "./auth.js";
import { readBrowserCookie, removeBrowserCookie, writeBrowserCookie } from "./browser-cookies.js";

/** Cart fields a shopper may set. */
export type OminityCartFields = Omit<CartInput, "items" | "promotionCodes">;

export interface OminityCartContextValue {
  readonly ready: boolean;
  /** Null until the first item is added. */
  readonly cart: Cart | null;
  readonly items: ReadonlyArray<CartItem>;
  readonly count: number;
  /** Applied promotion codes; their effect is in `cart.discountAmount` and each item's `discountAmount`. */
  readonly promotionCodes: ReadonlyArray<string>;
  readonly pending: boolean;
  readonly error: OminityActionError | null;
  /** Adds a product (or a product id); `offerId` picks one of its offers. Creates the cart on the first add. */
  add(product: Product | number, quantity?: number, offerId?: number): Promise<void>;
  setQuantity(itemId: number, quantity: number): Promise<void>;
  remove(itemId: number): Promise<void>;
  /** Forgets the cart: the next add starts a new one. */
  clear(): Promise<void>;
  update(fields: OminityCartFields): Promise<void>;
  setCountry(country: string): Promise<void>;
  /** Rejects with code `promotion_code_not_applied` when Ominity does not keep the code on the cart. */
  applyPromotionCode(code: string): Promise<void>;
  removePromotionCode(code: string): Promise<void>;
  refresh(): Promise<void>;
  /** The client for this cart's calls (`Ominity-Cart-Token`; through the proxy when signed in). */
  cartClient(): ChannelClient;
  /** The cart token of an order placed in this browser (for its payment and thank-you pages). */
  orderToken(orderId: number | string): string | undefined;
  /** A client that can read an order placed in this browser, or the signed-in user's order. */
  orderClient(orderId: number | string): ChannelClient;
  /** @internal Used by `useCheckout` after an order is placed. */
  completed(order: { readonly id: number | string }): void;
}

export interface OminityWishlistContextValue {
  readonly items: ReadonlyArray<Product>;
  has(productId: number): boolean;
  add(product: Product): void;
  remove(productId: number): void;
  toggle(product: Product): void;
  clear(): void;
}

export interface OminityCartProviderProps {
  readonly children: ReactNode;
  /** The country of a new cart (ISO 3166-1 alpha-2). Defaults to the channel's first country. */
  readonly country?: string | undefined;
  /** The cookie of the cart (`<id>:<token>`). Defaults to `ominity_cart`. */
  readonly cookieName?: string | undefined;
  /** The cookie of orders placed in this browser. Defaults to `ominity_orders`. */
  readonly ordersCookieName?: string | undefined;
}

const CartContext = createContext<OminityCartContextValue | null>(null);
const WishlistContext = createContext<OminityWishlistContextValue | null>(null);

function totals(cart: Cart | null) {
  return {
    cartCount: cart?.totalQuantity ?? 0,
    cartSubtotal: commerceMoneyValue(cart?.subtotalAmount),
    ...(cart ? { currency: commerceMoneyCurrency(cart.totalAmount) ?? cart.currency.toUpperCase() } : {}),
  };
}

function isGone(error: unknown): boolean {
  return error instanceof OminityApiError && (error.status === 404 || error.status === 401 || error.status === 403 || error.status === 410);
}

/** Cart statuses that still take changes; anything else (checked out, expired) starts a new cart. */
const OPEN_STATUSES = new Set(["", "active", "open"]);

/**
 * The shopping cart, straight on the Channel API: the cart id and its cart token in the `ominity_cart` cookie
 * (readable by the app, so server components can render it too). Signed in, cart calls go through the proxy so the
 * order belongs to the user and the active customer.
 */
export function OminityCartProvider(props: OminityCartProviderProps) {
  const cookieName = props.cookieName ?? DEFAULT_OMINITY_CART_COOKIE;
  const ordersCookieName = props.ordersCookieName ?? DEFAULT_OMINITY_ORDERS_COOKIE;
  const clients = useOminityClients();
  const auth = useAuth();
  const signedIn = auth.status === "authenticated";
  const [cart, setCart] = useState<Cart | null>(null);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<OminityActionError | null>(null);
  const latest = useRef<Cart | null>(cart);
  latest.current = cart;
  const stored = useRef<OminityStoredCart | null>(null);
  const countryRef = useRef<Promise<string> | null>(null);

  const base = signedIn ? clients.user : clients.public;
  const clientFor = useCallback((token?: string) => base.withContext(token ? { cartToken: token } : {}), [base]);

  const remember = useCallback((next: OminityStoredCart | null) => {
    stored.current = next;
    if (next) writeBrowserCookie(cookieName, serializeOminityCartCookie(next), DEFAULT_OMINITY_CART_MAX_AGE_SECONDS);
    else removeBrowserCookie(cookieName);
  }, [cookieName]);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    setPending((count) => count + 1);
    setError(null);
    try {
      return await action();
    } catch (caught) {
      const failure = toOminitySdkError(caught);
      setError(failure);
      throw failure;
    } finally {
      setPending((count) => count - 1);
    }
  }, []);

  /** Reloads the cart; a cart Ominity no longer knows (or that was checked out) is forgotten. */
  const reload = useCallback(async (): Promise<Cart | null> => {
    const current = stored.current;
    if (!current) {
      setCart(null);
      return null;
    }
    try {
      const next = await clientFor(current.token).commerce.carts.get(current.id);
      if (!OPEN_STATUSES.has(next.status ?? "")) {
        remember(null);
        setCart(null);
        return null;
      }
      latest.current = next;
      setCart(next);
      return next;
    } catch (caught) {
      if (isGone(caught)) {
        remember(null);
        setCart(null);
        return null;
      }
      throw caught;
    }
  }, [clientFor, remember]);

  const refresh = useCallback(async () => {
    if (stored.current === null) stored.current = parseOminityCartCookie(readBrowserCookie(cookieName));
    await reload().catch((caught: unknown) => setError(toOminitySdkError(caught)));
    setReady(true);
  }, [cookieName, reload]);

  // Signing in or out changes the client the cart is read with.
  useEffect(() => {
    if (auth.ready) void refresh();
  }, [auth.ready, auth.user?.id, refresh]);

  const defaultCountry = useCallback((): Promise<string> => {
    if (props.country) return Promise.resolve(props.country.toUpperCase());
    countryRef.current ??= clients.public.channel.countries().then((page) => {
      const first = page.items[0]?.code;
      if (!first) throw new OminityActionError("The channel has no countries to sell to.", 409, "no_country");
      return first.toUpperCase();
    }).catch((caught: unknown) => {
      countryRef.current = null;
      throw caught;
    });
    return countryRef.current;
  }, [clients.public, props.country]);

  const change = useCallback(async (action: (client: ChannelClient, current: OminityStoredCart) => Promise<unknown>): Promise<Cart | null> => {
    const current = stored.current;
    if (!current) throw new OminityActionError("There is no cart yet.", 409, "no_cart");
    try {
      await action(clientFor(current.token), current);
    } finally {
      // A failed change may still have reached Ominity: show what the cart really holds.
      await reload().catch(() => undefined);
    }
    return latest.current;
  }, [clientFor, reload]);

  const update = useCallback((fields: CartInput) => run(async () => {
    await change((client, current) => client.commerce.carts.update(current.id, fields));
  }), [change, run]);

  const ordersCookie = useCallback(() => parseOminityOrdersCookie(readBrowserCookie(ordersCookieName)), [ordersCookieName]);

  const value = useMemo<OminityCartContextValue>(() => {
    const promotionCodes = cart?.promotionCodes ?? [];
    return {
      ready,
      cart,
      items: cart?.items ?? [],
      count: cart?.totalQuantity ?? 0,
      promotionCodes,
      pending: pending > 0,
      error,
      add: (product, quantity = 1, offerId) => run(async () => {
        const productId = typeof product === "object" ? product.id : product;
        const item = { productId, quantity, ...(offerId !== undefined ? { productOfferId: offerId } : {}) };
        let next: Cart | null;
        if (stored.current) {
          next = await change((client, current) => client.commerce.carts.items.add(current.id, item));
        } else {
          const created = await clientFor().commerce.carts.create({ country: await defaultCountry(), items: [item] });
          remember({ id: String(created.id), token: created.token });
          const { token: _token, ...rest } = created;
          next = rest as Cart;
          latest.current = next;
          setCart(next);
        }
        const price = typeof product === "object" ? resolveCommerceProductPrice({ offers: product.offers ?? [] }) : null;
        emitCommerceEvent("cart_item_added", {
          productId: String(productId),
          quantity,
          ...(typeof product === "object" ? { ...(product.sku ? { sku: product.sku } : {}), title: product.title } : {}),
          ...(price ? { unitPrice: commerceMoneyValue(price) } : {}),
          ...totals(next),
        });
      }),
      setQuantity: (itemId, quantity) => run(async () => {
        const previous = latest.current?.items.find((item) => item.id === itemId);
        const next = await change((client, current) => quantity <= 0
          ? client.commerce.carts.items.delete(current.id, itemId)
          : client.commerce.carts.items.update(current.id, itemId, { quantity }));
        emitCommerceEvent(quantity <= 0 ? "cart_item_removed" : "cart_item_quantity_updated", {
          itemId: String(itemId),
          ...(previous ? { productId: String(previous.productId), quantity, previousQuantity: previous.quantity } : { quantity }),
          ...totals(next),
        });
      }),
      remove: (itemId) => run(async () => {
        const previous = latest.current?.items.find((item) => item.id === itemId);
        const next = await change((client, current) => client.commerce.carts.items.delete(current.id, itemId));
        emitCommerceEvent("cart_item_removed", {
          itemId: String(itemId),
          ...(previous ? { productId: String(previous.productId), quantity: previous.quantity } : {}),
          ...totals(next),
        });
      }),
      clear: async () => {
        remember(null);
        setCart(null);
      },
      update,
      setCountry: (country) => update({ country: country.toUpperCase() }),
      applyPromotionCode: (code) => run(async () => {
        const normalized = code.trim();
        if (!normalized || promotionCodes.includes(normalized)) return;
        const next = await change((client, current) => client.commerce.carts.update(current.id, { promotionCodes: [...promotionCodes, normalized] }));
        // Ominity drops codes that do not exist or do not apply instead of refusing the update.
        const kept = next?.promotionCodes ?? [];
        if (!kept.some((entry) => entry.toLowerCase() === normalized.toLowerCase())) {
          throw new OminityActionError("This promotion code is not valid for your cart.", 422, "promotion_code_not_applied", {
            fields: { promotionCodes: ["This promotion code is not valid for your cart."] },
          });
        }
        emitCommerceEvent("promotion_code_applied", { code: normalized, promotionCodes: kept });
      }),
      removePromotionCode: async (code) => {
        const codes = promotionCodes.filter((entry) => entry !== code);
        await update({ promotionCodes: codes });
        emitCommerceEvent("promotion_code_removed", { code, promotionCodes: codes });
      },
      refresh,
      cartClient: () => clientFor(stored.current?.token),
      orderToken: (orderId) => rememberedOrderToken(ordersCookie(), orderId),
      orderClient: (orderId) => clientFor(rememberedOrderToken(ordersCookie(), orderId)),
      completed: (order) => {
        const current = stored.current;
        if (current) {
          const entry: OminityStoredOrder = { id: String(order.id), token: current.token };
          writeBrowserCookie(ordersCookieName, serializeOminityOrdersCookie(ordersCookie(), entry), DEFAULT_OMINITY_CART_MAX_AGE_SECONDS);
        }
        remember(null);
        latest.current = null;
        setCart(null);
      },
    };
  }, [cart, change, clientFor, defaultCountry, error, ordersCookie, ordersCookieName, pending, ready, refresh, remember, run, update]);

  return <CartContext.Provider value={value}>{props.children}</CartContext.Provider>;
}

export function OminityWishlistProvider({ children, storageKey = "ominity:wishlist" }: { readonly children: ReactNode; readonly storageKey?: string | undefined }) {
  const [items, setItems] = useState<ReadonlyArray<Product>>([]);

  // Read after mount (the server render has no storage); write only when the shopper changes the list, so a remount
  // never saves the empty initial list over the stored one.
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]") as unknown;
      if (Array.isArray(saved)) setItems(saved as Product[]);
    } catch {
      // Unreadable storage starts an empty wishlist.
    }
  }, [storageKey]);

  const change = useCallback((next: (current: ReadonlyArray<Product>) => ReadonlyArray<Product>) => {
    setItems((current) => {
      const updated = next(current);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(updated));
      } catch {
        // Storage may be unavailable; the wishlist still works for this visit.
      }
      return updated;
    });
  }, [storageKey]);

  const value = useMemo<OminityWishlistContextValue>(() => {
    const has = (productId: number) => items.some((item) => item.id === productId);
    const add = (product: Product) => {
      if (has(product.id)) return;
      change((current) => [...current, product]);
      emitCommerceEvent("wishlist_item_added", { productId: String(product.id), ...(product.sku ? { sku: product.sku } : {}), title: product.title });
    };
    const remove = (productId: number) => {
      change((current) => current.filter((item) => item.id !== productId));
      emitCommerceEvent("wishlist_item_removed", { productId: String(productId) });
    };
    return {
      items,
      has,
      add,
      remove,
      toggle: (product) => (has(product.id) ? remove(product.id) : add(product)),
      clear: () => change(() => []),
    };
  }, [change, items]);

  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

/**
 * The shopping cart on the Channel API: items, quantities, country, promotion codes and totals (`Cart`,
 * `CartItem`). The cart id and token live in the `ominity_cart` cookie.
 */
export function useCart(): OminityCartContextValue {
  const value = useContext(CartContext);
  if (!value) throw new Error("useCart must be used inside OminityProvider.");
  return value;
}

/** Products saved for later, kept in this browser's storage. */
export function useWishlist(): OminityWishlistContextValue {
  const value = useContext(WishlistContext);
  if (!value) throw new Error("useWishlist must be used inside OminityProvider.");
  return value;
}
