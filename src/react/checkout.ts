"use client";

import { OminityApiError } from "@ominity/api-typescript/channel";
import type { CheckoutInput, Order, Payment, PaymentIssuer, PaymentMethod, ShippingMethod } from "@ominity/api-typescript/channel";
import { useCallback, useRef, useState } from "react";

import type { OminityActionError } from "../actions/client.js";
import { useOminityQuery } from "../actions/react.js";
import { emitCommerceEvent } from "../commerce/events.js";
import { commerceMoneyCurrency, commerceMoneyValue } from "../commerce/model-helpers.js";
import { toOminitySdkError } from "../sdk/errors.js";
import { useOminityClients } from "../sdk/react.js";
import { useCart, type OminityCartContextValue } from "./cart.js";

export interface OminityPaymentInput {
  /** One of `paymentMethods` (its numeric `id`). */
  readonly paymentMethodId: number;
  /** One of `issuers(paymentMethodId)` (its `id`), for methods with issuers. */
  readonly issuerId?: number | undefined;
  /** Where the payment provider sends the shopper back; must be on one of the channel's domains. */
  readonly redirectUrl: string;
}

export type OminityPlaceOrderInput = CheckoutInput;

export interface UseCheckoutResult extends OminityCartContextValue {
  /** False for carts with only digital items or services: skip the shipping step. */
  readonly shippingRequired: boolean;
  readonly shippingMethods: ReadonlyArray<ShippingMethod>;
  readonly paymentMethods: ReadonlyArray<PaymentMethod>;
  readonly methodsLoading: boolean;
  /** The order placed by `placeOrder` in this checkout. */
  readonly order: Order | null;
  readonly checkoutPending: boolean;
  readonly checkoutError: OminityActionError | null;
  selectShippingMethod(shippingMethodId: string): Promise<void>;
  /** The enabled issuers of a payment method (iDEAL's banks). */
  issuers(paymentMethodId: number): Promise<ReadonlyArray<PaymentIssuer>>;
  /**
   * Places the order from the cart (`POST commerce/carts/{cart}/checkout`). A retry after a failed attempt reuses
   * the same idempotency key, so the order is never placed twice. Starts a new cart afterwards.
   */
  placeOrder(input?: OminityPlaceOrderInput): Promise<Order>;
  /** Starts a payment; send the shopper to `payment._links.checkout.href` when it has one. */
  pay(orderId: number | string, input: OminityPaymentInput): Promise<Payment>;
  getOrder(orderId: number | string): Promise<Order>;
  listPayments(orderId: number | string): Promise<ReadonlyArray<Payment>>;
}

function newKey(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Everything a checkout page needs on top of `useCart`: shipping and payment methods, placing the order and paying
 * it, all straight on the Channel API with the cart token (through the proxy when signed in). Orders stay readable
 * by this browser through their remembered token (`ominity_orders`), and by the signed-in customer.
 */
export function useCheckout(options: { readonly loadMethods?: boolean } = {}): UseCheckoutResult {
  const cart = useCart();
  const clients = useOminityClients();
  const loadMethods = options.loadMethods ?? true;
  const [order, setOrder] = useState<Order | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<OminityActionError | null>(null);
  const shippingRequired = cart.cart?.isShippingRequired ?? true;
  const cartId = cart.cart?.id ?? null;
  const shippingKey = `${cartId ?? ""}|${cart.cart?.country ?? ""}|${cart.cart?.shippingAddress?.country ?? ""}|${cart.count}`;
  // One key per cart until the order is placed: a retry of a checkout that timed out cannot place a second order.
  const checkoutKey = useRef<{ cartId: string; key: string } | null>(null);

  const shippingLoader = useCallback(
    async () => (cartId && shippingRequired ? (await cart.cartClient().commerce.carts.shippingMethods(cartId)).items : []),
    // `shippingKey` reloads the methods when the destination or the contents change.
    [cartId, shippingKey, shippingRequired],
  );
  const paymentLoader = useCallback(async () => (await clients.public.commerce.paymentMethods.list()).items, [clients.public]);
  const shipping = useOminityQuery(shippingLoader, { enabled: loadMethods && cart.ready });
  const payment = useOminityQuery(paymentLoader, { enabled: loadMethods });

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

  return {
    ...cart,
    shippingRequired,
    shippingMethods: shipping.data ?? [],
    paymentMethods: payment.data ?? [],
    methodsLoading: shipping.loading || payment.loading,
    order,
    checkoutPending: pending > 0,
    checkoutError: error,
    selectShippingMethod: (shippingMethodId) => cart.update({ shippingMethodId }),
    issuers: (paymentMethodId) => run(async () => (await clients.public.commerce.paymentMethods.issuers(paymentMethodId)).items),
    placeOrder: (input = {}) => run(async () => {
      if (!cartId) throw toOminitySdkError({ message: "Your cart is empty.", status: 409, code: "no_cart" });
      if (checkoutKey.current?.cartId !== cartId) checkoutKey.current = { cartId, key: newKey() };
      let placed: Order;
      try {
        placed = await cart.cartClient().commerce.carts.checkout(cartId, input, {
          idempotencyKey: checkoutKey.current.key,
          // The same key may be retried safely.
          retries: { maxRetries: 2 },
        });
      } catch (caught) {
        // Ominity answered and refused (an empty cart, a missing field): the next attempt is a new checkout. After a
        // failed connection or a server error the key is kept, so a checkout that did reach Ominity is not repeated.
        if (caught instanceof OminityApiError && caught.status < 500) checkoutKey.current = null;
        throw caught;
      }
      checkoutKey.current = null;
      setOrder(placed);
      cart.completed(placed);
      const currency = commerceMoneyCurrency(placed.totalAmount);
      emitCommerceEvent("checkout_completed", {
        orderId: String(placed.id),
        ...(placed.number ? { orderNumber: placed.number } : {}),
        total: commerceMoneyValue(placed.totalAmount),
        ...(currency ? { currency } : {}),
      });
      return placed;
    }),
    pay: (orderId, input) => run(() => cart.orderClient(orderId).commerce.orders.payments.create(orderId, {
      paymentMethodId: input.paymentMethodId,
      redirectUrl: input.redirectUrl,
      ...(input.issuerId !== undefined ? { issuerId: input.issuerId } : {}),
    }, { idempotencyKey: newKey() })),
    getOrder: (orderId) => run(() => cart.orderClient(orderId).commerce.orders.get(orderId)),
    listPayments: (orderId) => run(async () => (await cart.orderClient(orderId).commerce.orders.payments.list(orderId)).items),
  };
}
