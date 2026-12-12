# The Channel API SDK in Next.js

`@ominity/next` uses `ChannelClient` from `@ominity/api-typescript/channel` everywhere. Configure it once, then call
any SDK method; new endpoints are available as soon as the SDK has them.

There are three kinds of client:

| Client | Where | Credentials |
|---|---|---|
| public | browser and server | the publishable key (`Ominity-Key: pk_…`) |
| user | browser | none in the browser: calls go to `/api/ominity/*`, the proxy adds the user's token |
| server | server only | the secret key when `OMINITY_SECRET_KEY` is set, else the publishable key; optionally a user's token |

```
browser ─ public client ───────────────────────────────▶ {OMINITY_URL}/api/channel/v1/…   (pk_…)
browser ─ user client ─▶ /api/ominity/… (your app) ─────▶ {OMINITY_URL}/api/channel/v1/…   (pk_… + Bearer token)
server  ─ server client ───────────────────────────────▶ {OMINITY_URL}/api/channel/v1/…   (secret key or pk_…)
```

## In client components

`OminityProvider` (or `OminitySdkProvider` from `@ominity/next/sdk/react` on its own) creates the public and user
clients from `NEXT_PUBLIC_OMINITY_URL` and `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY`, or its `config` prop, with the
page's `language`, `currency` and the preview token of a storefront preview.

```tsx
const publicSdk = useOminityPublicSdk(); // ChannelClient with the publishable key
const userSdk = useOminitySdk();         // ChannelClient through the proxy
const { forCustomer } = useOminityClients();
const customerSdk = forCustomer(42);     // the user client with Ominity-Customer: 42
```

Outside React: `createOminityPublicClient({ config })` and `createOminityUserClient({ config, origin })` from
`@ominity/next/sdk`.

### Queries

`useOminitySdkQuery(loader, { key, client })` loads data with `loading`, `ready`, `error` and `refresh`. It reloads
when `key` changes (compared by value), cancels the superseded request through `signal`, and never returns data
loaded for a previous key. `client` is `"user"` (default), `"public"` or a `ChannelClient`.

```tsx
const subscription = useOminitySdkQuery(
  (sdk, { signal }) => sdk.subscriptions.get(customerId, id, undefined, { signal }),
  { key: [customerId, id] },
);

const product = useOminitySdkQuery(
  (sdk, { signal }) => sdk.commerce.products.get(productId, { include: "offers" }, { signal }),
  { key: [productId], client: "public" },
);
```

### Paginated lists

`useOminitySdkPaginatedQuery` passes `page` and `limit` (at most 100) to a loader that returns the SDK's `Page`, and
returns `items`, `page`, `count`, `totalPages`, `hasNext`, `hasPrevious`, `setPage`, `next`, `previous`, `loadMore` and
`refresh`. While the next page loads, the current one stays shown.

```tsx
const orders = useOminitySdkPaginatedQuery(
  (sdk, { page, limit, signal }) => sdk.commerce.customers.orders(customerId, { page, limit, sort: "-createdAt" }, { signal }),
  { key: [customerId], pageSize: 25 },
);
// mode: "append" adds each page to `items` for "load more" lists, with `loadingMore` while it loads.
```

### Mutations

`useOminitySdkMutation(action, { onSuccess, onError, client })` returns `execute`, `pending`, `data`, `error` and
`reset`.

```tsx
const rename = useOminitySdkMutation((sdk, name: string) => sdk.account.update({ firstName: name }));
await rename.execute("Jamie");
```

### The active customer

`useOminityCustomerSdkQuery`, `useOminityCustomerSdkPaginatedQuery` and `useOminityCustomerSdkMutation` add
`Ominity-Customer` and the active `customerId`, wait until it is known, reload after an account switch without showing
the previous customer's data, and can require customer permissions as an early UI check (`permission`). See
[customer accounts](customer-accounts.md).

## The proxy

`createOminityRouteHandlers` serves it at `/api/ominity/*`. On its own:

```ts
// app/api/ominity/[...path]/route.ts
import { createOminityProxyRouteHandlers } from "@ominity/next/sdk/server";

export const { GET, POST, PUT, PATCH, DELETE } = createOminityProxyRouteHandlers();
```

For every request the proxy:

- forwards to `{OMINITY_URL}/api/channel/v1/<path>` with the publishable key, never the secret key;
- adds `Authorization: Bearer <access token>` from the session cookie when the user is signed in, refreshing it shortly
  before it expires;
- forwards only `Accept`, `Accept-Language`, `Content-Type`, `Idempotency-Key`, `If-Match`, `If-None-Match`,
  `Ominity-Currency`, `Ominity-Customer`, `Ominity-Cart-Token` and `Ominity-Preview`; browser cookies and any
  `Authorization` header are dropped;
- refuses cross-site requests (403), paths with `.`/`..` or backslashes (404), other methods (405) and bodies over
  1 MiB (413);
- answers with `Cache-Control: private, no-store`, keeping the content, rate-limit, preview, execution and request-id
  headers, and points the answer's API links at the site, so following them (`page.nextPage()`) goes through the
  proxy too;
- clears the session cookie when Ominity refuses the token (401), except for a preview that ended;
- answers 502/504 without details when Ominity cannot be reached.

The proxy adds no authorization of its own: Ominity checks the user and, with `Ominity-Customer`, the membership and
permissions on every call.

## On the server

```ts
import { createOminityServerClient } from "@ominity/next/sdk/server";

const client = createOminityServerClient({ request, language: "en" });
```

Options: `config`, `request` (forwards the visitor's IP and user agent), `publishable: true` (use the publishable key
even when a secret key is set), `accessToken`, `customer`, `language`, `currency`, `cartToken`, `preview`, `modules`,
`timeoutMs`, `retries`. One base client per configuration is kept; the request context (token, language, visitor) is added with `withContext`.
`getOminityUserClient()` from `@ominity/next/auth/server` returns one with the signed-in user's token.

## Errors

Hooks report errors as `OminityActionError` (`status`, `code`, `message`, `details.fields`, `retryAfter`,
`details.executionId`). `toOminitySdkError(error)` from `@ominity/next/sdk` does the same for direct SDK calls, and
`toOminityErrorResponse(error)` turns one into a route answer (5xx with a generic message). `code` is the Channel
API's code (`validation_failed`, `subscription.next_period_locked`, ...); network failures have status `0` and code
`request_failed`, a cancelled call `aborted`.
