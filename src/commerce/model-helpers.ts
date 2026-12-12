import type { Money } from "@ominity/api-typescript/channel";

/** An amount as the API answers it; older answers used `amount` instead of `value`. */
export type CurrencyAmount = Partial<Money> & { readonly amount?: string | undefined };

/** The number in an SDK amount such as `cart.totalAmount` (`{ value: "12.50", currency: "EUR" }`); 0 when missing. */
export function commerceMoneyValue(amount: CurrencyAmount | null | undefined): number {
  const parsed = Number.parseFloat(amount?.value ?? amount?.amount ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The currency of an SDK amount, upper-cased. */
export function commerceMoneyCurrency(amount: CurrencyAmount | null | undefined): string | undefined {
  return amount?.currency ? amount.currency.toUpperCase() : undefined;
}
