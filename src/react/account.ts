"use client";

import type {
  Address,
  AddressInput,
  CreateAddressInput,
  Invoice,
  Mandate,
  Order,
  Payment,
  Subscription,
  SubscriptionChange,
  SubscriptionChangeQuoteInput,
} from "@ominity/api-typescript/channel";
import { useCallback, useState } from "react";

import type { OminityActionError } from "../actions/client.js";
import { CUSTOMER_PERMISSIONS } from "../customer-accounts/permissions.js";
import {
  useOminityCustomerAccounts,
  useOminityCustomerSdkPaginatedQuery,
  useOminityCustomerSdkQuery,
} from "../customer-accounts/react.js";
import { CustomerAccountsError } from "../customer-accounts/errors.js";
import { toOminitySdkError } from "../sdk/errors.js";
import type { UseOminitySdkPaginatedQueryOptions } from "../sdk/react.js";

export interface UseAccountListOptions extends Omit<UseOminitySdkPaginatedQueryOptions, "key" | "client"> {
  /** API sort, e.g. `-createdAt`. */
  readonly sort?: string | undefined;
  readonly include?: string | undefined;
  readonly filter?: Readonly<Record<string, string | number | boolean | null>> | undefined;
}

/** Runs account mutations with shared `pending` and `error` state. */
function useMutations() {
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<OminityActionError | null>(null);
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
  return { pending: pending > 0, error, run };
}

/** The active customer's id and its client (`Ominity-Customer`); throws without an active customer. */
function useActiveCustomer() {
  const { activeCustomerId, customerClient } = useOminityCustomerAccounts();
  return useCallback(() => {
    if (activeCustomerId === null || !customerClient) {
      throw new CustomerAccountsError("No customer account is active.", 409, "no_active_customer");
    }
    return { customerId: activeCustomerId, sdk: customerClient };
  }, [activeCustomerId, customerClient]);
}

function listRequest(options: UseAccountListOptions, page: number, limit: number) {
  return {
    page,
    limit,
    sort: options.sort ?? "-createdAt",
    ...(options.include ? { include: options.include } : {}),
    ...(options.filter ? { filter: { ...options.filter } } : {}),
  };
}

function listKey(options: UseAccountListOptions): unknown {
  return [options.sort, options.include, options.filter];
}

function saveFile(data: ArrayBuffer, type: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The active customer's orders, page by page, and cancelling an unpaid one. */
export function useOrders(options: UseAccountListOptions = {}) {
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkPaginatedQuery<Order>(
    (sdk, { customerId, page, limit, signal }) => sdk.commerce.customers.orders(customerId, listRequest(options, page, limit), { signal }),
    { ...options, key: listKey(options), permission: CUSTOMER_PERMISSIONS.ordersView },
  );
  return {
    ...list,
    pending,
    actionError: error,
    get: (id: number | string, include?: string) => active().sdk.commerce.orders.get(id, include ? { include } : undefined),
    /** Cancels an order that is not paid or fulfilled yet. */
    cancel: (id: number | string): Promise<Order> => run(async () => {
      const order = await active().sdk.commerce.orders.cancel(id);
      await list.refresh();
      return order;
    }),
    /** The payments of an order. */
    payments: (id: number | string) => run(async () => (await active().sdk.commerce.orders.payments.list(id)).items as ReadonlyArray<Payment>),
  };
}

/** The active customer's invoices, with PDF downloads. */
export function useInvoices(options: UseAccountListOptions = {}) {
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkPaginatedQuery<Invoice>(
    (sdk, { customerId, page, limit, signal }) => sdk.commerce.customers.invoices(customerId, listRequest(options, page, limit), { signal }),
    { ...options, key: listKey(options), permission: CUSTOMER_PERMISSIONS.invoicesView },
  );
  const downloadPdf = (id: number) => run(async () => (await active().sdk.commerce.invoices.pdf(id)).data);

  return {
    ...list,
    pending,
    actionError: error,
    get: (id: number) => active().sdk.commerce.invoices.get(id),
    /** The PDF's bytes. */
    downloadPdf,
    /** Saves the invoice PDF in the browser, named after the invoice number. */
    async download(invoice: Pick<Invoice, "id" | "number">) {
      saveFile(await downloadPdf(invoice.id), "application/pdf", `${invoice.number || `invoice-${invoice.id}`}.pdf`);
    },
  };
}

/** The active customer's payments. */
export function usePayments(options: UseAccountListOptions = {}) {
  return useOminityCustomerSdkPaginatedQuery<Payment>(
    (sdk, { customerId, page, limit, signal }) => sdk.commerce.customers.payments.list(customerId, listRequest(options, page, limit), { signal }),
    { ...options, key: listKey(options), permission: CUSTOMER_PERMISSIONS.paymentsView },
  );
}

/** The active customer's mandates (stored payment methods for recurring payments), and revoking one. */
export function useMandates() {
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkQuery(
    async (sdk, { customerId, signal }) => (await sdk.commerce.customers.mandates.list(customerId, { limit: 100 }, { signal })).items as ReadonlyArray<Mandate>,
    { permission: CUSTOMER_PERMISSIONS.mandatesView },
  );
  return {
    mandates: list.data ?? [],
    loading: list.loading,
    ready: list.ready,
    error: list.error,
    refresh: list.refresh,
    pending,
    actionError: error,
    revoke: (id: number | string): Promise<void> => run(async () => {
      const { sdk, customerId } = active();
      await sdk.commerce.customers.mandates.delete(customerId, id);
      await list.refresh();
    }),
  };
}

type Timing = "immediate" | "period_end";

function useSubscriptionActions(refresh: () => Promise<unknown>) {
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const after = <T,>(action: () => Promise<T>) => run(async () => {
    const result = await action();
    await refresh();
    return result;
  });
  const call = <T,>(action: (sdk: ReturnType<typeof active>["sdk"], customerId: number) => Promise<T>) => {
    const { sdk, customerId } = active();
    return action(sdk, customerId);
  };

  return {
    pending,
    actionError: error,
    /** The offers the subscription can change to, each with its quote at the default timing. */
    options: (subscriptionId: number) => run(() => call((sdk, customerId) => sdk.subscriptions.options(customerId, subscriptionId))),
    /**
     * Prices a change to another offer (`toOfferId`, one of the options) or to another number of `seats`, with a
     * `timing` where the merchant allows one; confirm it with `confirmChange`.
     */
    quoteChange: (subscriptionId: number, input: SubscriptionChangeQuoteInput): Promise<SubscriptionChange> => run(() =>
      call((sdk, customerId) => sdk.subscriptions.quoteChange(customerId, subscriptionId, input))),
    /** Makes a quoted change (by its quote's id). */
    confirmChange: (subscriptionId: number, quoteId: string | number): Promise<SubscriptionChange> => after(() =>
      call((sdk, customerId) => sdk.subscriptions.change(customerId, subscriptionId, { quoteId }))),
    /** Withdraws a scheduled change, or an immediate upgrade that is not paid yet. */
    withdrawChange: (subscriptionId: number, changeId: string | number): Promise<void> => after(async () => {
      await call((sdk, customerId) => sdk.subscriptions.cancelChange(customerId, subscriptionId, changeId));
    }),
    /** Quotes the cancellation: its date, notice period and minimum term. */
    quoteCancellation: (subscriptionId: number, timing?: Timing): Promise<SubscriptionChange> => run(() =>
      call((sdk, customerId) => sdk.subscriptions.quoteCancellation(customerId, subscriptionId, timing ? { timing } : {}))),
    confirmCancellation: (subscriptionId: number, quoteId: string | number): Promise<SubscriptionChange> => after(() =>
      call((sdk, customerId) => sdk.subscriptions.cancel(customerId, subscriptionId, { quoteId }))),
    revokeCancellation: (subscriptionId: number): Promise<void> => after(async () => {
      await call((sdk, customerId) => sdk.subscriptions.withdrawCancellation(customerId, subscriptionId));
    }),
  };
}

/**
 * The active customer's subscriptions (Subscriptions module) with changes (upgrade, downgrade, seats) and
 * cancellation, both quote-then-confirm.
 */
export function useSubscriptions(options: UseAccountListOptions = {}) {
  const list = useOminityCustomerSdkPaginatedQuery<Subscription>(
    (sdk, { customerId, page, limit, signal }) => sdk.subscriptions.list(customerId, listRequest(options, page, limit), { signal }),
    { ...options, key: listKey(options), permission: CUSTOMER_PERMISSIONS.subscriptionsView },
  );
  return { ...list, ...useSubscriptionActions(list.refresh) };
}

/** One subscription of the active customer, with the same actions as `useSubscriptions`. */
export function useSubscription(subscriptionId: number, options: { readonly include?: string | undefined } = {}) {
  const query = useOminityCustomerSdkQuery<Subscription>(
    (sdk, { customerId, signal }) => sdk.subscriptions.get(customerId, subscriptionId, options.include ? { include: options.include } : undefined, { signal }),
    { key: [subscriptionId, options.include], permission: CUSTOMER_PERMISSIONS.subscriptionsView },
  );
  return { ...query, subscription: query.data ?? null, ...useSubscriptionActions(query.refresh) };
}

/** The active customer's address book. */
export function useAddresses() {
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkQuery(
    async (sdk, { customerId, signal }) => (await sdk.commerce.customers.addresses.list(customerId, { signal })).items as ReadonlyArray<Address>,
    { permission: CUSTOMER_PERMISSIONS.addressesView },
  );
  const after = <T,>(action: () => Promise<T>) => run(async () => {
    const result = await action();
    await list.refresh();
    return result;
  });

  return {
    addresses: list.data ?? [],
    loading: list.loading,
    ready: list.ready,
    error: list.error,
    refresh: list.refresh,
    pending,
    actionError: error,
    create: (data: CreateAddressInput) => after(() => {
      const { sdk, customerId } = active();
      return sdk.commerce.customers.addresses.create(customerId, data);
    }),
    update: (id: number, data: AddressInput) => after(() => {
      const { sdk, customerId } = active();
      return sdk.commerce.customers.addresses.update(customerId, id, data);
    }),
    remove: (id: number) => after(async () => {
      const { sdk, customerId } = active();
      await sdk.commerce.customers.addresses.delete(customerId, id);
    }),
  };
}
