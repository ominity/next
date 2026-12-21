"use client";

import type {
  AutoTopUp,
  BuyCreditInput,
  CreateSpendingLimitInput,
  CreditEntry,
  CustomerCredit,
  CustomerUsage,
  MeteringGrant,
  SaveAutoTopUpInput,
  SpendingLimit,
  SubscriptionEntitlements,
  SubscriptionUsage,
  TopUp,
  UpdateSpendingLimitInput,
} from "@ominity/api-typescript/channel";

import type { OminityActionError } from "../actions/client.js";
import { CUSTOMER_PERMISSIONS } from "../customer-accounts/permissions.js";
import {
  useOminityCustomerAccounts,
  useOminityCustomerSdkPaginatedQuery,
  useOminityCustomerSdkQuery,
} from "../customer-accounts/react.js";
import { useOminitySdkQuery, type UseOminitySdkPaginatedQueryOptions } from "../sdk/react.js";
import { useActiveCustomer, useMutations } from "./account-internals.js";

/*
 * Usage-based billing (the Metering module) for the active customer: usage so far and the forecast, what the plan
 * gives, spending limits, prepaid credit and its top-ups. The usage, limit and top-up endpoints exist only on
 * installations with the Metering module; there they answer 404 and these hooks report `available: false` instead
 * of an error, so the page can leave the section out. Amounts are decimal strings; usage is an estimate.
 */

/** Whether an error says the endpoint does not exist here (no Metering module): a 404. */
export function isMeteringUnavailable(error: Pick<OminityActionError, "status"> | null | undefined): boolean {
  return error?.status === 404;
}

/** A query's state with a 404 reported as `available: false` rather than as an error. */
function availability(query: { readonly error: OminityActionError | null; readonly loading: boolean; readonly ready: boolean }) {
  const unavailable = isMeteringUnavailable(query.error);
  return {
    /** False when the installation has no Metering module (the endpoint answered 404). */
    available: !unavailable,
    loading: query.loading,
    ready: query.ready,
    error: unavailable ? null : query.error,
  };
}

/**
 * The active customer's usage overview: each subscription's usage cost so far in its current period with the
 * forecast to the period's end, the totals per currency and the spending limits (`commerce.subscriptions.view`).
 *
 * `currencies` are the currencies the customer uses (its subscriptions, credit, spending limits and automatic
 * top-ups). When it uses none yet, or the overview cannot be read, it is the channel's default currency, so there is
 * always one to offer in a form.
 */
export function useUsage() {
  const query = useOminityCustomerSdkQuery<CustomerUsage>(
    (sdk, { customerId, signal }) => sdk.metering.usage(customerId, { signal }),
    { permission: CUSTOMER_PERMISSIONS.subscriptionsView },
  );
  const state = availability(query);
  const used = query.data?.currencies ?? [];
  const accounts = useOminityCustomerAccounts();
  // Only once the overview answered (or cannot be read), so the channel is asked only when needed.
  const settled = accounts.ready && accounts.activeCustomerId !== null && state.ready && !state.loading;
  const channel = useOminitySdkQuery(
    async (sdk, { signal }) => {
      const currencies = (await sdk.channel.currencies({ signal })).items;
      return (currencies.find((currency) => currency.isDefault) ?? currencies[0])?.code ?? null;
    },
    { client: "public", enabled: settled && used.length === 0 },
  );
  const fallback = channel.data ? [channel.data.toUpperCase()] : [];

  return {
    ...state,
    usage: query.data ?? null,
    /** The currencies the customer uses, sorted; else the channel's default currency (empty until it is known). */
    currencies: used.length > 0 ? used : fallback,
    refresh: query.refresh,
  };
}

/** What a subscription's usage looks like: the current period and the billed ones, and what its plan gives. */
export interface SubscriptionUsageDetails {
  /** The current period so far (an estimate) and the last billed periods. */
  readonly usage: SubscriptionUsage;
  /** Every feature of the plan; metered ones with their limit, used, remaining and reset time. */
  readonly entitlements: SubscriptionEntitlements;
  /** Extra quantity given on top of the plan, revoked ones included. */
  readonly grants: ReadonlyArray<MeteringGrant>;
}

/** One subscription's usage, entitlements and grants (`commerce.subscriptions.view`). */
export function useSubscriptionUsage(subscriptionId: number) {
  const query = useOminityCustomerSdkQuery<SubscriptionUsageDetails>(
    async (sdk, { customerId, signal }) => {
      const [usage, entitlements, grants] = await Promise.all([
        sdk.metering.subscriptionUsage(customerId, subscriptionId, { signal }),
        sdk.metering.entitlements(customerId, subscriptionId, { signal }),
        sdk.metering.grants(customerId, subscriptionId, { signal }),
      ]);
      return { usage, entitlements, grants: grants.items };
    },
    { key: [subscriptionId], permission: CUSTOMER_PERMISSIONS.subscriptionsView },
  );
  return {
    ...availability(query),
    usage: query.data?.usage ?? null,
    entitlements: query.data?.entitlements.features ?? [],
    grants: query.data?.grants ?? [],
    refresh: query.refresh,
  };
}

/**
 * The active customer's spending limits with what was spent this period (`commerce.invoices.view`), and setting,
 * changing and removing them (`commerce.payments.manage`). Setting a limit again for the same scope and currency
 * changes it; with `onReach: "stop"` usage that costs money is refused once the limit is reached.
 */
export function useSpendingLimits() {
  const accounts = useOminityCustomerAccounts();
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkQuery(
    async (sdk, { customerId, signal }) => (await sdk.metering.spendingLimits.list(customerId, { signal })).items as ReadonlyArray<SpendingLimit>,
    { permission: CUSTOMER_PERMISSIONS.invoicesView },
  );
  const after = <T,>(action: () => Promise<T>) => run(async () => {
    const result = await action();
    await list.refresh();
    return result;
  });

  return {
    ...availability(list),
    spendingLimits: list.data ?? [],
    refresh: list.refresh,
    /** Whether the user may set, change and remove limits. */
    canManage: accounts.can(CUSTOMER_PERMISSIONS.paymentsManage),
    pending,
    actionError: error,
    create: (input: CreateSpendingLimitInput): Promise<SpendingLimit> => after(() => {
      const { sdk, customerId } = active();
      return sdk.metering.spendingLimits.create(customerId, input);
    }),
    update: (id: number, input: UpdateSpendingLimitInput): Promise<SpendingLimit> => after(() => {
      const { sdk, customerId } = active();
      return sdk.metering.spendingLimits.update(customerId, id, input);
    }),
    remove: (id: number): Promise<void> => after(async () => {
      const { sdk, customerId } = active();
      await sdk.metering.spendingLimits.delete(customerId, id);
    }),
  };
}

/** The active customer's prepaid credit: balance, held and available per currency (`commerce.invoices.view`). */
export function useCredit() {
  const query = useOminityCustomerSdkQuery<CustomerCredit>(
    (sdk, { customerId, signal }) => sdk.commerce.customers.credit(customerId, { signal }),
    { permission: CUSTOMER_PERMISSIONS.invoicesView },
  );
  return {
    credit: query.data ?? null,
    balances: query.data?.balances ?? [],
    loading: query.loading,
    ready: query.ready,
    error: query.error,
    refresh: query.refresh,
  };
}

export interface UseCreditEntriesOptions extends Omit<UseOminitySdkPaginatedQueryOptions, "key" | "client"> {
  /** Only entries in this currency. */
  readonly currency?: string | undefined;
}

/** The credit ledger of the active customer, newest first (`commerce.invoices.view`). */
export function useCreditEntries(options: UseCreditEntriesOptions = {}) {
  return useOminityCustomerSdkPaginatedQuery<CreditEntry>(
    (sdk, { customerId, page, limit, signal }) => sdk.commerce.customers.creditEntries(
      customerId,
      { page, limit, ...(options.currency ? { currency: options.currency } : {}) },
      { signal },
    ),
    { ...options, key: [options.currency], permission: CUSTOMER_PERMISSIONS.invoicesView },
  );
}

/**
 * The credit the active customer bought (`commerce.invoices.view`), and buying more (`commerce.orders.place`).
 * `buy` places an order for the credit and returns the top-up; pay its `orderId` like any other order. Once paid,
 * the amount is on the balance and pays usage first.
 */
export function useTopUps(options: Omit<UseOminitySdkPaginatedQueryOptions, "key" | "client"> = {}) {
  const accounts = useOminityCustomerAccounts();
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkPaginatedQuery<TopUp>(
    (sdk, { customerId, page, limit, signal }) => sdk.metering.topUps.list(customerId, { page, limit }, { signal }),
    { ...options, permission: CUSTOMER_PERMISSIONS.invoicesView },
  );

  return {
    ...list,
    ...availability(list),
    /** Whether the user may buy credit. */
    canBuy: accounts.can(CUSTOMER_PERMISSIONS.ordersPlace),
    pending,
    actionError: error,
    buy: (input: BuyCreditInput): Promise<TopUp> => run(async () => {
      const { sdk, customerId } = active();
      const topUp = await sdk.metering.topUps.buy(customerId, input);
      await list.refresh();
      return topUp;
    }),
  };
}

/**
 * Automatic top-up of the active customer, one per currency (`commerce.mandates.view`), and setting it up, changing
 * or turning it off (`commerce.mandates.manage`). It charges a valid mandate; saving it is the customer's consent.
 */
export function useAutoTopUps() {
  const accounts = useOminityCustomerAccounts();
  const active = useActiveCustomer();
  const { run, pending, error } = useMutations();
  const list = useOminityCustomerSdkQuery(
    async (sdk, { customerId, signal }) => (await sdk.metering.autoTopUps.list(customerId, { signal })).items as ReadonlyArray<AutoTopUp>,
    { permission: CUSTOMER_PERMISSIONS.mandatesView },
  );

  return {
    ...availability(list),
    autoTopUps: list.data ?? [],
    refresh: list.refresh,
    /** Whether the user may change automatic top-up. */
    canManage: accounts.can(CUSTOMER_PERMISSIONS.mandatesManage),
    pending,
    actionError: error,
    /** The saved setting; null after turning off one that was never set up (the API answers 204). */
    save: (input: SaveAutoTopUpInput): Promise<AutoTopUp | null> => run(async () => {
      const { sdk, customerId } = active();
      const saved = await sdk.metering.autoTopUps.save(customerId, input);
      await list.refresh();
      return "id" in saved ? saved as AutoTopUp : null;
    }),
  };
}
