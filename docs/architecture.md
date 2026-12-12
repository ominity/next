# Architecture Overview

`@ominity/next` is structured as a reusable CMS integration core, not a website theme.

## Layers

Everything talks to the Channel API (`{OMINITY_URL}/api/channel/v1`) through `ChannelClient` from
`@ominity/api-typescript/channel`. The browser calls it directly with the publishable key; only calls that need the
signed-in user's token go through the site's proxy.

1. **Configuration (`src/config.ts`)**
   - `readOminityConfig()` reads `OMINITY_URL`, `OMINITY_PUBLISHABLE_KEY`, `OMINITY_SECRET_KEY`,
     `OMINITY_STOREFRONT_CLIENT_ID` and `OMINITY_SESSION_SECRET`

2. **CMS layer (`src/cms`)**
   - pages, routes, route resolution, menus and the channel (languages, countries, currencies) through `ChannelClient`
   - normalizes API payloads into stable internal models
   - routing, locale and metadata utilities

3. **Rendering layer (`src/cms/rendering`)**
   - project component registry and recursive rendering of nested component trees

4. **Next integration layer (`src/next`)**
   - route param resolution, page fetching, static params, sitemaps
   - storefront previews (draft mode with `Ominity-Preview`)
   - visitor tracking straight to `tracking/events`

5. **Forms layer (`src/forms`)**
   - client form renderer; submissions and uploads straight to the Channel API

6. **SDK clients and proxy (`src/sdk`)**
   - public, user and server `ChannelClient`s and their React hooks
   - the token-attaching proxy `/api/ominity/*` → `/api/channel/v1/*`

7. **Auth (`src/auth`)**
   - sign-in routes (password with MFA, email code, passkey, sign-up, hosted and social sign-in with PKCE)
   - the encrypted HttpOnly session cookie and its refresh

8. **Commerce and customer accounts (`src/commerce`, `src/customer-accounts`)**
   - the cart token cookie, pricing, routing and money helpers, commerce events
   - memberships, permissions, teams

9. **Browser hooks and routes (`src/react`, `src/routes`)**
   - `OminityProvider` and the hooks (`useAuth`, `useUser`, `useCustomer`, `useCart`, `useCheckout`, `useOrders`, ...),
     all returning SDK models
   - `createOminityRouteHandlers`, one App Router catch-all for the auth routes, the proxy, previews and the Dev Tool

## Design principles

- **Server-first** by default
- **Client boundaries only where needed** (interactive blocks can be Client Components)
- **Explicit API surface** (small, documented helpers)
- **No project assumptions** (no built-in website UI components)
- **Strong boundaries** between data normalization, rendering, and framework glue

## Data flow

1. App route receives `params`
2. Route resolver matches incoming path to a CMS route + locale
3. CMS client fetches page by localized path
4. Normalizer produces stable `CmsPage`
5. Renderer resolves registry entries and renders nested components recursively
6. Metadata/sitemap helpers derive SEO output from normalized page/route data

## Why normalize early

Ominity API responses can evolve. Normalizing once at the boundary keeps:

- renderer and route helpers stable
- downstream project code predictable
- debugging simpler (clear input/output contracts)
