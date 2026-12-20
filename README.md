# `@ominity/next`

The Next.js App Router integration for Ominity storefronts, built on the Channel API (`/api/channel/v1`).

- **CMS**: pages, routes, menus and the channel's locales through `ChannelClient`, a recursive renderer with a
  project-owned component registry, route resolution, static params, metadata, sitemaps and storefront previews
- **Browser hooks**: one `OminityProvider` and hooks for sign-in, the user's account, customer accounts and teams,
  cart, checkout, wishlist, orders, invoices, subscriptions and addresses, all returning `@ominity/api-typescript`
  models
- **Server routes**: one App Router catch-all for the sign-in flows, the token-attaching proxy, previews and the Dev
  Tool
- **Forms and tracking**: forms submit straight to the Channel API; tracking events are posted from the browser
- **Actions**: validated server handlers plus headless request, resource, query and mutation helpers

The package ships no UI. Each site owns its components and design.

## How it talks to Ominity

The browser calls the Channel API **directly** with the channel's publishable key (`pk_…`) for everything that needs
no user: CMS reads, the cart, checkout, payment methods, forms and tracking. The cart token lives in a cookie of the
site and goes along as `Ominity-Cart-Token`.

Only the signed-in user's tokens need the server. They stay in an encrypted HttpOnly cookie
(`ominity_session`), and calls that need them go through a thin proxy, `/api/ominity/*` → `/api/channel/v1/*`, which
adds `Authorization: Bearer …` and nothing else. No client secret exists anywhere: the storefront signs users in as a
public OAuth client (password, email code, passkey, MFA, or hosted/social sign-in with PKCE).

## Install

```bash
pnpm add @ominity/next @ominity/api-typescript@^2.0.0
# Forms:
pnpm add @ominity/api-module-forms@^2.0.0 react-hook-form
```

Peer dependencies: `@ominity/api-typescript` `^2.0.0`, `next` `^15 || ^16`, `react` and `react-dom` `^18 || ^19`;
optionally `@ominity/api-module-forms` `^2.0.0` and `react-hook-form` `^7`.

> **Before release:** this branch builds against local checkouts of `@ominity/api-typescript` 2.0 and
> `@ominity/api-module-forms` 2.0 (`pnpm.overrides` with `file:` links in `package.json`). Remove the overrides once
> both are published as `^2.0.0`.

Upgrading from 2.x? See [`docs/migration-3.0.md`](docs/migration-3.0.md).

## Configuration

| Variable | Where | What |
|---|---|---|
| `OMINITY_URL` / `NEXT_PUBLIC_OMINITY_URL` | server / browser | The Ominity installation, e.g. `https://shop.example.test` |
| `OMINITY_PUBLISHABLE_KEY` / `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY` | server / browser | The channel's publishable key (`pk_…`) |
| `OMINITY_SECRET_KEY` | server only, optional | The channel's secret key (32 characters, no prefix) for server-side reads that need it; never sent to the browser or through the proxy |
| `OMINITY_STOREFRONT_CLIENT_ID` | server | The channel's storefront OAuth client (public, no secret) |
| `OMINITY_SESSION_SECRET` | server | At least 32 characters; encrypts the session cookie. Required in production |

`readOminityConfig()` reads them (overrides first); the browser reads the `NEXT_PUBLIC_` pair or the `config` prop of
`OminityProvider`.

## Quick start

### 1) Mount the server routes

```ts
// app/api/[...ominity]/route.ts
import { createOminityRouteHandlers } from "@ominity/next/routes";

export const { GET, POST, PATCH, PUT, DELETE } = createOminityRouteHandlers({
  devTool: process.env.NODE_ENV !== "production",
});
```

| Path | Feature |
|---|---|
| `/api/auth/*` | sign-in flows that end in tokens, `me`, refresh, sign-out, hosted and social sign-in (PKCE) |
| `/api/ominity/*` | the token-attaching proxy to `/api/channel/v1/*` |
| `/api/draft` | storefront previews (`?ominityPreview=prv_…`) |
| `/api/dev-tool/requests` | the Dev Tool (only with `devTool: true`) |

Set `auth`, `proxy` or `draft` to `false` to switch one off, or `basePath` to move them.

### 2) Wrap the app in the provider

```tsx
// app/providers.tsx
"use client";

import { OminityProvider } from "@ominity/next/react";

export function Providers({ children, locale }: { children: React.ReactNode; locale: string }) {
  return (
    <OminityProvider language={locale} tracking={{ enabled: true }}>
      {children}
    </OminityProvider>
  );
}
```

### 3) Read the CMS on the server

```ts
// lib/ominity.ts
import { createOminitySiteSupport } from "@ominity/next/next";

export const siteSupport = createOminitySiteSupport({
  getConfig: () => ({
    // url / publishableKey / secretKey default to the OMINITY_* variables.
    debugLogs: process.env.NODE_ENV !== "production",
    localeSegmentStrategy: "language",
    canonicalRedirectPolicy: "if-not-canonical",
    stringLinkStrategy: "localize-relative",
    trailingSlash: false,
    basePath: "",
  }),
});

export const cmsClient = siteSupport.getCmsClient();
```

The channel (`GET channel`, `channel/languages`, `channel/countries`, `channel/currencies`) is the source of truth for
locales, countries and currencies.

```tsx
// app/[[...slug]]/page.tsx
import { fetchCmsPageForParams } from "@ominity/next/next";
import { renderCmsPage } from "@ominity/next/cms/rendering";

import { cmsClient, siteSupport } from "@/lib/ominity";
import { cmsRegistry } from "@/lib/cms-registry";

export default async function CmsPage({ params }: { params: Promise<{ slug?: string[] }> }) {
  const routing = await siteSupport.getChannelAwareCmsRouting();
  const routes = await cmsClient.getRoutes();
  const resolved = await fetchCmsPageForParams({ client: cmsClient, routes, params: await params, routing });
  if (!resolved) return null;

  return renderCmsPage({
    page: resolved.page,
    registry: cmsRegistry,
    context: { page: resolved.page, locale: resolved.route.locale, path: resolved.route.incomingPath, preview: false, debug: false },
  });
}
```

```ts
// lib/cms-registry.ts
import { createCmsRegistry, defineCmsComponent } from "@ominity/next/cms/rendering";

export const cmsRegistry = createCmsRegistry([
  defineCmsComponent("hero", HeroBlock),
  defineCmsComponent("carousel", CarouselBlock), // can be a Client Component
]);
```

## SSG / ISR / SSR

The package does not force one rendering mode: `generateCmsStaticParams` for SSG, route-level `revalidate` for ISR,
dynamic rendering for SSR. Client Components can be nested in rendered CMS pages.

## The Channel API on the server

```ts
import { createOminityServerClient } from "@ominity/next/sdk/server";
import { getOminitySession, getOminityUserClient } from "@ominity/next/auth/server";

const client = createOminityServerClient({ language: "en" }); // secret key when set, else the publishable key
const products = await client.commerce.products.list({ limit: 12, include: "offers" });

const session = await getOminitySession(); // null when signed out
const user = await getOminityUserClient(); // ChannelClient with the user's token, or null
const account = user ? await user.account.get() : null;
```

Pass `request` to forward the visitor's IP and user agent (`Ominity-Visitor-Ip`, `Ominity-Visitor-Agent`) when the
secret key is used.

## Hooks in the browser

| Hook | What |
|---|---|
| `useAuth` | sign-in state and every sign-in flow, see [`docs/auth.md`](docs/auth.md) |
| `useUser`, `usePasskeys`, `useSignIns` | the signed-in account: profile, password, phone, MFA, recovery codes, passkeys, sign-ins |
| `useCart`, `useCheckout`, `useWishlist` | see [`docs/commerce.md`](docs/commerce.md) |
| `useCustomer`, `usePermission`, `Can`, `useCustomerTeam` | customer accounts, permissions and teams, see [`docs/customer-accounts.md`](docs/customer-accounts.md) |
| `useOrders`, `useInvoices`, `usePayments`, `useMandates`, `useSubscriptions`, `useAddresses` | the active customer's data |
| `useUsage`, `useSubscriptionUsage`, `useSpendingLimits`, `useCredit`, `useCreditEntries`, `useTopUps`, `useAutoTopUps` | usage so far and expected, spending limits, prepaid credit, see [`docs/customer-accounts.md`](docs/customer-accounts.md#usage-spending-limits-and-credit) |
| `useOminitySdkQuery`, `useOminitySdkPaginatedQuery`, `useOminitySdkMutation` | any other Channel API call, see [`docs/sdk.md`](docs/sdk.md) |

## Actions and resource helpers

`@ominity/next/actions/server` creates typed App Router actions with Standard Schema validation, safe errors,
no-store responses, origin checks and optional idempotency. The channel-key, signed-in-user and active-customer
factories hand the action a `ChannelClient`. See [`docs/actions.md`](docs/actions.md).

## SEO and sitemaps

`@ominity/next/seo` provides reusable helpers for CMS sitemaps, sitemap XML,
Organization/WebSite/CreativeWork/Breadcrumb JSON-LD, FAQ extraction, and safe
JSON-LD serialization. Pass `siteSupport.getSupportedLocales()` to
`buildCmsSitemap` to emit the active languages configured on the current
channel.

## Locale-aware links

`createCmsLinkResolver` accepts route objects or string links.

Built-in route defaults:

- `page` → `/{locale?}/{slug}`
- `product` → `/{locale?}/p/{sku}-{slug}` (prefix configurable)
- `category` → `/{locale?}/c/{slug}` (hierarchical slugs supported, prefix configurable)

Example route object:

```ts
{
  resource: "route",
  name: "page",
  locale: "en",
  parameters: {
    id: 2,
    slug: "contact-us"
  }
}
```

You can override link generation per route type with custom resolvers.
You can also override the built-in product/category prefixes with `defaultRoutePrefixes`.

## Localized slugs for hard-coded pages

For non-CMS routes (for example `/auth/login`), you can keep slug translations in JSON-style maps and let `@ominity/next` resolve canonical locale paths and alternates:

```ts
import {
  buildLocalizedSlugAlternates,
  buildLocalizedStaticPath,
} from "@ominity/next/next";

const slugByLocale = {
  en: "login",
  nl: "inloggen",
};

const canonicalPath = buildLocalizedStaticPath({
  routing,
  locale: "nl",
  prefixPath: "/auth",
  slugByLocale,
});
// -> /nl/auth/inloggen (depends on locale strategy)

const { alternates } = buildLocalizedSlugAlternates({
  routing,
  locale: "nl",
  prefixPath: "/auth",
  slugByLocale,
  baseUrl: "https://www.example.com",
});
```

These helpers use your configured/routing locales as the source of truth and gracefully fall back from locale code (e.g. `nl-BE`) to language code (e.g. `nl`) when needed.

`buildLocalizedSlugAlternates` is strategy-aware:

- `language`: emits language-only `hreflang` keys (`en`, `nl`, ...)
- `country-language`: emits country-language keys (`en-BE`, `nl-BE`, ...) and can expand all combinations with:

```ts
const { alternates } = buildLocalizedSlugAlternates({
  routing,
  locale: "nl-BE",
  slugByLocale,
  countries: ["BE", "NL"],
  languages: ["en", "nl"],
});
```

For CMS pages, `buildNextMetadataFromPage` accepts the same routing-aware inputs via:

- `routing`
- `alternateLanguages`
- `alternateCountries`

## Localized route templates

For routes that need nested static paths or placeholders, use localized templates instead of simple slug maps.

Examples:

- `payment`: `"checkout/payment"` or `"something/checkout/payment"`
- `product`: `"p/{sku}-{slug}"`
- `category`: `"c/{slug}"`

```ts
import {
  buildLocalizedRouteAlternates,
  buildLocalizedRoutePath,
} from "@ominity/next/next";

const paymentPath = buildLocalizedRoutePath({
  routing,
  locale: "nl",
  templateByLocale: {
    en: "checkout/payment",
    nl: "afrekenen/betalen",
  },
});
// -> /nl/afrekenen/betalen (depends on locale strategy)

const productPath = buildLocalizedRoutePath({
  routing,
  locale: "nl",
  templateByLocale: {
    en: "p/{sku}-{slug}",
    nl: "product/{sku}-{slug}",
  },
  params: {
    sku: "ABC-123",
    slug: "fiets-band",
  },
});
// -> /nl/product/ABC-123-fiets-band

const { alternates } = buildLocalizedRouteAlternates({
  routing,
  locale: "nl",
  templateByLocale: {
    en: "checkout/payment",
    nl: "afrekenen/betalen",
  },
  baseUrl: "https://www.example.com",
});
```

Template notes:

- `{param}` supports strings, numbers, and arrays (arrays expand as hierarchical segments when the segment is exactly `{param}`).
- Mixed segments like `{sku}-{slug}` require scalar values.

## next-intl bridge

`@ominity/next` now exposes `next-intl` APIs through `@ominity/next/intl`:

```ts
import {
  NextIntlClientProvider,
  defineRouting,
  useTranslations,
} from "@ominity/next/intl";
```

This lets starter projects consume `next-intl` via `@ominity/next` without adding a separate direct dependency first.

## Forms

`@ominity/next/forms` renders Ominity forms and submits them straight to the Channel API
(`POST extensions/forms/{form}/submissions`; reCAPTCHA is checked by Ominity). File fields upload through
`POST extensions/forms/{form}/uploads` and the presigned URL it answers, at submit.

```tsx
"use client";

import { FormRenderer, tailwindDefaultTheme } from "@ominity/next/forms";

export function ContactForm({ form }: { form: OminityForm }) {
  return <FormRenderer form={form} styled themeOverride={tailwindDefaultTheme} defaultPhoneCountry="BE" />;
}
```

Inside `OminityProvider` the renderer uses its public client; pass `client` otherwise, or `submitUrl` to post to an
endpoint of your own instead. Read a form on the server with `createFormsClient({ config })` or
`createFormsClient({ client })`. See [`docs/forms.md`](docs/forms.md).

## Visitor tracking

With `tracking={{ enabled: true }}` on `OminityProvider`, events go from the browser to `POST tracking/events` with the
publishable key and the visitor id in `Ominity-Visitor`; the signed-in user is added to every event. No route of your
own is needed. `TrackingProvider` (`@ominity/next/tracking/provider`) does the same without `OminityProvider` when it
gets `config={{ url, publishableKey }}`, or posts to an `endpoint` of your own.

It tracks `page_view` (also on App Router navigation), `session_start`, `scroll_depth` at 25/50/75/100,
`outbound_click`, `file_download` and `form_submit`, plus opt-in clicks with `data-ominity-event`:

```tsx
<button data-ominity-event="button_click" data-ominity-title="Hero CTA" data-ominity-metadata='{"placement":"hero"}'>
  Shop now
</button>
```

`TrackingPageMetadata` registers the Ominity resource a page comes from (a CMS page, a product), so every event on it
carries an `origin_resource`. On the server, `ensureVisitorIdCookie` (`@ominity/next/tracking`) shares one visitor id
between browser events and server calls.

## Ominity Dev Tool

`@ominity/next/dev-tool` provides the development-only Ominity Dev Tool for
integrations. It captures SDK calls through its request-capture fetcher/HTTP client,
groups them by page load or async request, and renders tabs for general
integration state, config health, the active channel, route/rendering,
cache/revalidation, auth/customer context, commerce, forms, tracking, searchable
API requests, and export/copy tooling.

Turn it on in the route (`devTool: true` serves `/api/dev-tool/requests`) and in `OminityProvider`, and render the
bar:

```tsx
"use client";

import { OminityDevTool, createOminityDevToolSnapshot } from "@ominity/next/dev-tool";
import { OminityProvider } from "@ominity/next/react";

export function Providers({ children }: { children: React.ReactNode }) {
  const enabled = process.env.NODE_ENV !== "production";

  return (
    <OminityProvider
      devTool={{ enabled, snapshot: createOminityDevToolSnapshot({ appName: "Storefront", environment: process.env.NODE_ENV, enabled }) }}
    >
      {children}
      <OminityDevTool enabled={enabled} theme="system" endpoint="/api/dev-tool/requests" />
    </OminityProvider>
  );
}
```

The Dev Tool automatically detects its package and SDK versions, browser
runtime, current route, and route locale. The customer-account and tracking state
inside `OminityProvider` register their Dev Tool capability automatically. Pass
explicit props to `OminityDevTool` for app-specific adapters or to override
auto-detected information; for example `auth={false}` hides the auth tab.

On the server, pass `await siteSupport.getDevToolChannelInfo()` as the
`channel` capability in the provider snapshot. It reuses the cached current
channel request and fills the Channel tab with the detected identity, active
state, locales, languages, countries, currencies, domains, and available
payment and shipping methods.

For Laravel Debugbar-style request history, pass a request context to
`createOminityDevToolFetcher` or `createOminityDevToolHttpClient`. Use the same
`pageId` for async requests that belong to the same browser page and set
`parentId` when an async call follows a page request.

## Public modules

- `@ominity/next` – the full surface
- `@ominity/next/react` – `OminityProvider` and every browser hook
- `@ominity/next/routes` – `createOminityRouteHandlers`, the single App Router catch-all
- `@ominity/next/cms`, `@ominity/next/cms/rendering` – CMS client, types, routing, locales, metadata; registry and renderer
- `@ominity/next/next` – App Router helpers, site support, draft mode
- `@ominity/next/forms` – forms renderer and client
- `@ominity/next/commerce` – pricing, money, routing helpers, cart cookie helpers, commerce events
- `@ominity/next/auth` – auth state types, `safeReturnTo`, `pathWithReturnTo`
- `@ominity/next/auth/server` – auth route handlers, the session cookie, `getOminitySession`, `getOminityUserClient`,
  `redirectIfOminitySignedIn`, `listOminitySocialProviders`
- `@ominity/next/customer-accounts`, `@ominity/next/customer-accounts/react` – permissions, types; account switching,
  teams and invitations
- `@ominity/next/sdk` – `createOminityPublicClient`, `createOminityUserClient`, error helpers
- `@ominity/next/sdk/react` – the SDK provider and query, paginated query and mutation hooks
- `@ominity/next/sdk/server` – `createOminityServerClient`, the proxy route handlers
- `@ominity/next/actions`, `@ominity/next/actions/react`, `@ominity/next/actions/server` – typed actions and helpers
- `@ominity/next/server`, `@ominity/next/server/client-ip` – server utilities
- `@ominity/next/dev-tool` (and `@ominity/next/debug`) – the Ominity Dev Tool
- `@ominity/next/seo` – sitemaps and structured data
- `@ominity/next/intl` – `next-intl` bridge
- `@ominity/next/tracking`, `@ominity/next/tracking/provider` – visitor id cookie helpers; the tracking provider

## Documentation

- [`docs/architecture.md`](docs/architecture.md)
- [`docs/auth.md`](docs/auth.md)
- [`docs/commerce.md`](docs/commerce.md)
- [`docs/customer-accounts.md`](docs/customer-accounts.md)
- [`docs/sdk.md`](docs/sdk.md)
- [`docs/actions.md`](docs/actions.md)
- [`docs/forms.md`](docs/forms.md)
- [`docs/rendering.md`](docs/rendering.md), [`docs/component-registry.md`](docs/component-registry.md)
- [`docs/routing.md`](docs/routing.md), [`docs/i18n.md`](docs/i18n.md), [`docs/ssg-isr-ssr.md`](docs/ssg-isr-ssr.md)
- [`docs/examples.md`](docs/examples.md), [`docs/troubleshooting.md`](docs/troubleshooting.md)
- [`docs/migration-3.0.md`](docs/migration-3.0.md), [`docs/migration-2.0.md`](docs/migration-2.0.md)
- [`CHANGELOG.md`](CHANGELOG.md)

## Development

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
