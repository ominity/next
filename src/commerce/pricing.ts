import type { Money, ProductOffer } from "@ominity/api-typescript/channel";

type UnknownRecord = Record<string, unknown>;

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return undefined;
}

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null ? value as UnknownRecord : null;
}

function extractAmount(value: unknown): number | undefined {
  const direct = asNumber(value);
  if (typeof direct === "number") {
    return direct;
  }

  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  return asNumber(record.value)
    ?? asNumber(record.amount)
    ?? asNumber(record.gross)
    ?? asNumber(record.price);
}

export type CommercePriceMapLike = Readonly<Record<string, unknown>>;

export interface ResolvePriceFromPriceMapInput {
  readonly prices: CommercePriceMapLike;
  readonly preferredCurrency?: string;
  readonly allowedCurrencies?: ReadonlyArray<string>;
  readonly fallbackCurrency?: string;
}

export function resolvePriceFromPriceMap(
  input: ResolvePriceFromPriceMapInput,
): Money | null {
  const normalizedEntries = Object.entries(input.prices)
    .map(([currency, value]) => ({
      currency: currency.trim().toUpperCase(),
      amount: extractAmount(value),
    }))
    .filter((entry): entry is { currency: string; amount: number } => {
      return entry.currency.length > 0 && typeof entry.amount === "number";
    });

  if (normalizedEntries.length === 0) {
    return null;
  }

  const allowedSet = new Set((input.allowedCurrencies ?? []).map((entry) => entry.trim().toUpperCase()));
  const isAllowedCurrency = (currency: string): boolean => {
    if (allowedSet.size === 0) {
      return true;
    }
    return allowedSet.has(currency);
  };

  const preferredCurrency = input.preferredCurrency?.trim().toUpperCase();
  if (preferredCurrency) {
    const preferred = normalizedEntries.find((entry) => {
      return entry.currency === preferredCurrency && isAllowedCurrency(entry.currency);
    });
    if (preferred) {
      return {
        currency: preferred.currency,
        value: String(preferred.amount),
      };
    }
  }

  const fallbackCurrency = input.fallbackCurrency?.trim().toUpperCase();
  if (fallbackCurrency) {
    const fallback = normalizedEntries.find((entry) => {
      return entry.currency === fallbackCurrency && isAllowedCurrency(entry.currency);
    });
    if (fallback) {
      return {
        currency: fallback.currency,
        value: String(fallback.amount),
      };
    }
  }

  const firstAllowed = normalizedEntries.find((entry) => isAllowedCurrency(entry.currency));
  if (firstAllowed) {
    return {
      currency: firstAllowed.currency,
      value: String(firstAllowed.amount),
    };
  }

  return null;
}

export interface ResolveCommerceProductPriceInput {
  readonly offers: ReadonlyArray<ProductOffer>;
  readonly preferredCurrency?: string;
  readonly allowedCurrencies?: ReadonlyArray<string>;
}

/**
 * The price of an offer for the current visitor from the Channel API's `terms` (already in the request's currency,
 * gross or net as the channel shows prices): `terms.total`. `terms.total.state` says whether it is `exact`, a `from`
 * price or `estimated`. Null when the offer has no amount (`quote_required`, `unavailable`, ...).
 */
export function offerTermsPrice(offer: ProductOffer): Money | null {
  const terms = asRecord(offer.terms);
  const total = asRecord(terms?.total);
  const amount = typeof total?.amount === "string" || typeof total?.amount === "number" ? String(total.amount) : undefined;
  const currency = typeof total?.currency === "string" ? total.currency : typeof terms?.currency === "string" ? terms.currency : undefined;
  if (!amount || !currency) return null;
  return { value: amount, currency: currency.toUpperCase() };
}

/** Selects an amount already returned by the backend; it never calculates one. */
export function resolveCommerceProductPrice(
  input: ResolveCommerceProductPriceInput,
): Money | null {
  const offer = input.offers.find((entry) => entry.isDefault) ?? input.offers.find((entry) => entry.quantity === 1) ?? input.offers[0];
  if (!offer) {
    return null;
  }

  const fromTerms = offerTermsPrice(offer);
  if (fromTerms) {
    return fromTerms;
  }

  const raw = offer as unknown as { readonly prices?: unknown; readonly price?: unknown };
  const prices = asRecord(raw.prices)
    ?? (asRecord(raw.price) && typeof asRecord(raw.price)?.currency === "string" ? { [String(asRecord(raw.price)?.currency)]: raw.price } : null);
  if (!prices) {
    return null;
  }

  return resolvePriceFromPriceMap({
    prices,
    ...(input.preferredCurrency ? { preferredCurrency: input.preferredCurrency } : {}),
    ...(input.allowedCurrencies ? { allowedCurrencies: input.allowedCurrencies } : {}),
  });
}
