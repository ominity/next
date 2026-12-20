"use client";

import { useCallback, useState } from "react";

import type { OminityActionError } from "../actions/client.js";
import { CustomerAccountsError } from "../customer-accounts/errors.js";
import { useOminityCustomerAccounts } from "../customer-accounts/react.js";
import { toOminitySdkError } from "../sdk/errors.js";

/** Runs account mutations with shared `pending` and `error` state. */
export function useMutations() {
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
export function useActiveCustomer() {
  const { activeCustomerId, customerClient } = useOminityCustomerAccounts();
  return useCallback(() => {
    if (activeCustomerId === null || !customerClient) {
      throw new CustomerAccountsError("No customer account is active.", 409, "no_active_customer");
    }
    return { customerId: activeCustomerId, sdk: customerClient };
  }, [activeCustomerId, customerClient]);
}
