"use client";

import type { ReactNode } from "react";

import type { OminityPublicConfig } from "../config.js";
import { OminityCustomerAccountsProvider } from "../customer-accounts/react.js";
import { OminityDebugProvider } from "../debug/context.js";
import type { OminityDebugSnapshot } from "../debug/types.js";
import { TrackingProvider, type TrackingProviderProps } from "../next/tracking-provider.js";
import { OminitySdkProvider } from "../sdk/react.js";
import { OminityAuthStateProvider, useAuth } from "./auth.js";
import { OminityCartProvider, OminityWishlistProvider } from "./cart.js";

export interface OminityProviderProps {
  readonly children: ReactNode;
  /**
   * `{ url, publishableKey }` (from `getOminityPublicConfig()` on the server). Defaults to
   * `NEXT_PUBLIC_OMINITY_URL` / `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY`.
   */
  readonly config?: OminityPublicConfig | undefined;
  /** The page's language (`Accept-Language` on every call). */
  readonly language?: string | undefined;
  /** The currency to price in (`Ominity-Currency`). */
  readonly currency?: string | undefined;
  /** Where the auth routes are mounted. Defaults to `/api/auth`. */
  readonly authBasePath?: string | undefined;
  /** Where the token-attaching proxy is mounted. Defaults to `/api/ominity`. */
  readonly proxyPath?: string | undefined;
  /** Cart options: the country of a new cart (defaults to the channel's first country) and cookie names. */
  readonly cart?: {
    readonly country?: string | undefined;
    readonly cookieName?: string | undefined;
    readonly ordersCookieName?: string | undefined;
  } | undefined;
  /** The cookie that remembers the active customer account. Defaults to `ominity_customer`. */
  readonly customerCookieName?: string | undefined;
  readonly wishlistStorageKey?: string | undefined;
  /** Visitor tracking straight to the Channel API (`POST tracking/events`); the signed-in user is added. Off by default. */
  readonly tracking?: (Omit<TrackingProviderProps, "children" | "userId"> & { readonly enabled: boolean }) | undefined;
  readonly devTool?: { readonly enabled: boolean; readonly snapshot?: OminityDebugSnapshot | undefined } | undefined;
}

function Tracking({ children, options }: { readonly children: ReactNode; readonly options: NonNullable<OminityProviderProps["tracking"]> }) {
  const auth = useAuth();
  return (
    <TrackingProvider
      {...options}
      {...(auth.user ? { userId: auth.user.id } : {})}
      extraMetadata={{
        ...(typeof options.extraMetadata === "object" ? options.extraMetadata : {}),
        auth_state: auth.user ? "authenticated" : "anonymous",
      }}
    >
      {children}
    </TrackingProvider>
  );
}

/**
 * Everything the hooks need, once at the root of the app:
 *
 * ```tsx
 * <OminityProvider config={getOminityPublicConfig()} language="nl" tracking={{ enabled: true }}>{children}</OminityProvider>
 * ```
 *
 * Then use `useAuth`, `useUser`, `useCustomer`, `usePermission`, `useCart`, `useCheckout`, `useWishlist`,
 * `useOrders`, `useInvoices`, `useSubscriptions`, `useAddresses`, `useMandates`, `useCustomerTeam` and the Channel API
 * clients through `useOminitySdk` (the signed-in user, via the proxy) and `useOminityPublicSdk` (publishable key).
 */
export function OminityProvider(props: OminityProviderProps) {
  const app = (
    <OminitySdkProvider
      config={props.config}
      language={props.language}
      currency={props.currency}
      proxyPath={props.proxyPath}
    >
      <OminityAuthStateProvider options={{ basePath: props.authBasePath }}>
        <OminityCustomerAccountsProvider cookieName={props.customerCookieName}>
          <OminityCartProvider
            country={props.cart?.country}
            cookieName={props.cart?.cookieName}
            ordersCookieName={props.cart?.ordersCookieName}
          >
            <OminityWishlistProvider storageKey={props.wishlistStorageKey}>
              {props.tracking?.enabled ? <Tracking options={props.tracking}>{props.children}</Tracking> : props.children}
            </OminityWishlistProvider>
          </OminityCartProvider>
        </OminityCustomerAccountsProvider>
      </OminityAuthStateProvider>
    </OminitySdkProvider>
  );

  return props.devTool
    ? (
      <OminityDebugProvider enabled={props.devTool.enabled} {...(props.devTool.snapshot ? { initialSnapshot: props.devTool.snapshot } : {})}>
        {app}
      </OminityDebugProvider>
    )
    : app;
}
