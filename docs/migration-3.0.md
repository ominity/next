# Migrating from 2.x to 3.0

3.0 moves the package from the legacy API (`/api/v1`, a server API key, an SDK gateway and server routes for every
feature) to the Channel API (`/api/channel/v1`) with `@ominity/api-typescript` 2.0:

- public reads, the cart, checkout, forms and tracking go **straight from the browser** with the channel's
  publishable key;
- the signed-in user's tokens stay on the server in an encrypted cookie, and calls that need them go through a thin
  proxy, `/api/ominity/*` → `/api/channel/v1/*`;
- sign-in uses the channel's public storefront client: no client secret.

Most hooks keep their names and shape. Server routes, configuration and the legacy SDK types change.

## 1. Dependencies

```bash
pnpm add @ominity/next@^3 @ominity/api-typescript@^2
pnpm add @ominity/api-module-forms@^2   # only for forms
```

Models are the Channel API's: import types from `@ominity/api-typescript/channel` (`Account`, `Cart`, `CartItem`,
`Order`, `Customer`, `Product`, ...) instead of `@ominity/api-typescript/models/components`.

## 2. Environment

| 2.x | 3.0 |
|---|---|
| `OMINITY_API_URL` (`https://tenant/api`) | `OMINITY_URL` (`https://tenant`, without `/api`), plus `NEXT_PUBLIC_OMINITY_URL` |
| `OMINITY_API_KEY` | `OMINITY_PUBLISHABLE_KEY` (`pk_…`), plus `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY`; `OMINITY_SECRET_KEY` (the secret key, no prefix; optional, server only) |
| `OMINITY_CHANNEL_ID` | gone: the key identifies the channel |
| `OMINITY_AUTH_CLIENT_ID` | `OMINITY_STOREFRONT_CLIENT_ID` |
| `OMINITY_AUTH_CLIENT_SECRET` | gone: the storefront client is public |
| `OMINITY_AUTH_SESSION_SECRET` | `OMINITY_SESSION_SECRET` |

The package reads these itself (`readOminityConfig()`); config objects no longer take `ominityBaseUrl`,
`ominityApiKey`, `channelId`, `authClientId`, `authClientSecret`, `authSessionSecret`, `apiVersion`,
`sdkHttpClient` or `nodeEnv`. Pass `config: { url, publishableKey, secretKey?, storefrontClientId?, sessionSecret? }`
to override them.

Add the site's origins to the channel's allowed origins in Ominity: the browser now calls the Channel API directly.
Add `{site}/api/auth/callback` to the storefront client's redirect URIs for hosted and social sign-in.

## 3. Routes

`createOminityRouteHandlers()` in `app/api/[...ominity]/route.ts` stays the one route file, with fewer routes:

| 2.x | 3.0 |
|---|---|
| `/api/auth/*` (many single-purpose routes) | `/api/auth/*`: `me`, `login`, `mfa/send`, `mfa/verify`, `mfa/recovery`, `email-code/verify`, `passkey/verify`, `register`, `email-verification/confirm`, `refresh`, `logout`, `sign-in`, `social/{provider}/start`, `callback` |
| `/api/ominity/v1/*` SDK gateway with allow-list rules | `/api/ominity/*`: the token-attaching proxy to `/api/channel/v1/*` |
| `/api/commerce/*` | gone: the browser calls the Channel API |
| `/api/customer-accounts/*` | gone: hooks use `account/customers` and `Ominity-Customer` through the proxy |
| `/api/events` (tracking proxy) | gone: `POST tracking/events` from the browser |
| `/api/forms/*` | gone: `extensions/forms/{form}/submissions` and `extensions/forms/{form}/uploads` from the browser |
| `/api/draft` | `/api/draft?ominityPreview=prv_…` (verified with `GET preview`) |

Route config options that are gone: `sdkGateway`, `commerce`, `customerAccounts`, `tracking`, `forms`,
`activeCustomerCookieName`, `activeCustomerCookieMaxAgeSeconds`, `invitationAcceptPath`,
`resolveInvitationAcceptUrl`, `socialLoginMfaPath`, `socialLoginErrorPath`. New: `auth`, `proxy`, `draft` (each can be
`false`), and `auth.afterSignInPath`, `auth.signInPath`, `auth.mfaPath`, `auth.hostedSignInChannel`.

`proxy.ts` no longer needs `handleOminitySocialLoginRedirect`: hosted and social sign-in end at `/api/auth/callback`,
which redirects to `returnTo`, or to `signInPath?authError=<code>` on a failure.

## 4. `OminityProvider`

| 2.x | 3.0 |
|---|---|
| `sdk={{ basePath, origin, language, ... }}` | `config={{ url, publishableKey }}` (or the `NEXT_PUBLIC_` variables), `language`, `currency`, `proxyPath` |
| `commerceBasePath` | gone; `cart={{ country, cookieName, ordersCookieName }}` |
| `customerAccounts={{ teamPageSize, autoLoadTeam, clientOptions }}` | `customerCookieName`; the team is `useCustomerTeam()` |
| `tracking={{ enabled, endpoint: "/api/events" }}` | `tracking={{ enabled }}` posts to the Channel API; `endpoint` stays for a route of your own |

## 5. Cookies

| 2.x | 3.0 |
|---|---|
| `ominity_auth_session` (signed) | `ominity_session` (AES-GCM encrypted), plus `ominity_auth_flow` for ten-minute sign-in flows |
| `ominity_cart_id` (HttpOnly) | `ominity_cart` = `<cartId>:<cartToken>` (readable by the browser; the token is the cart's credential) |
| `ominity_active_customer` (HttpOnly) | `ominity_customer` (readable by the browser) |
| — | `ominity_orders` (orders placed in this browser), `ominity_preview` (preview token) |

Existing 2.x sessions and carts are not migrated: users sign in again and start a new cart.

## 6. Hooks

### `useAuth`

- `mfaMethods` is a list of `{ method, hint }` (`[{ method: "sms", hint: "•••• 56" }]`), not `UserMfaMethod`
  models.
- `user` is the Channel API's `Account`.
- `socialSignInUrl(provider: string, returnTo?)` takes the provider's key (`google`); `listSocialProviders()` answers
  `{ id, provider, name, icon }`.
- `sendEmailCode(email, { redirectUrl })` takes the link target.
- `register(input)` may answer `verification_required`; new `resendVerification` and
  `confirmEmailVerification({ code, email? })` (the emailed code signs in). `marketingConsent` is replaced by
  `marketingTopics` and `consentText`.
- `resetPassword({ token, uid, password })` (or `{ token, email, password }`); the reset link carries `?token=&uid=`.
- New: `hostedSignInUrl(returnTo, { screen })`.
- `signOut()` now revokes the tokens at Ominity.

### `useUser`

- New: `changePassword({ currentPassword?, password })`.
- `disableMfa(method)` and `regenerateRecoveryCodes()` take no proof (the MFA proof types `OminityMfaProof`,
  `OminityMfaMethodProof` are gone); `useUser().sendMfaCode` is gone.
- `enableMfa(method, { phone? })` answers the SDK's `MfaMethod` (the authenticator's `details`); `confirmMfa(method,
  code)`.
- `recoveryCodes()` and `regenerateRecoveryCodes()` answer a list of `RecoveryCode` (`{ id, code, usedAt }`).
- `sendPhoneCode()` answers `{ expiresAt }`; `verifyPhone(code)` answers the reloaded account.

### `useLoginActivity`

Renamed `useSignIns` (`GET account/sign-ins`); `useLoginActivity` stays as an alias. `toPublicLoginActivity` and the
login-activity route handlers are gone.

### `usePasskeys`

Same members; ids are numbers and the models are the SDK's `Passkey`.

### `useCart`

- Item ids are numbers: `setQuantity(itemId: number, ...)`, `remove(itemId: number)`.
- `add(product | productId, quantity, offerId?)` creates the cart (in `cart.country` or the channel's first country)
  on the first add.
- New: `setCountry`, `cartClient()`, `orderToken(orderId)`, `orderClient(orderId)`.
- The promotion code error is `promotion_code_not_applied` (was `PROMOTION_CODE_NOT_APPLIED`).
- `OminityCartSnapshot` is gone; read `cart` and `items`.

### `useCheckout`

- `placeOrder({ email, notes })` sends the SDK's `CheckoutInput` (was `{ fields }`), with an idempotency key.
- `pay(orderId, { paymentMethodId, issuerId?, redirectUrl })`; payment method and issuer ids are numbers.
- New: `issuers(paymentMethodId)`, `getOrder(orderId)`, `listPayments(orderId)`.

### Customer accounts

- Memberships are `CustomerMembership` (`{ customerId, customer, isOwner, role, permissions }`), built from
  `account/customers`, instead of the legacy `CustomerUser`.
- Permission names are the platform's: users stay `commerce.users.view`/`.manage`, subscriptions are
  `commerce.subscriptions.view`/`.manage`; new `CUSTOMER_PERMISSIONS` entries for the `…notify` permissions and
  `auditLogView`.
- `useOminityCustomerAccounts()` no longer has `client` (the deprecated resource clients) or the team state; use
  `useCustomerTeam()` (`members`, `invitations`, `roles`, `invite`, `updateMemberRole`, `removeMember`,
  `revokeInvitation`). `invite({ email, roleId, acceptUrl, language? })` needs the storefront's invitation page
  (`acceptUrl` with `{token}`).
- Permission checks use the platform's names (`CUSTOMER_PERMISSIONS`).
- `useOminityCustomerQuery` is gone; use `useOminityCustomerSdkQuery`.
- New hooks: `usePayments`, `useMandates`.

### `useSubscriptions`

- `quoteChange(id, input)`, `confirmChange(id, quoteId)`, `withdrawChange(id, changeId)`, `quoteCancellation(id,
  timing?)`, `confirmCancellation(id, quoteId)`, `revokeCancellation(id)`, `options(id)`.
- Pausing (`setPaused`) and transitions are gone: the Channel API has neither.

### SDK hooks

- `useOminitySdk()` returns a `ChannelClient` (through the proxy); `useOminityPublicSdk()` one with the publishable
  key. Calls use the Channel SDK's methods (`sdk.commerce.customers.orders(customerId, params)` instead of
  `sdk.commerce.customerOrders.list({ customerId, ... })`).
- Paginated loaders return the SDK's `Page` (`items`, `count`, `hasNextPage()`); `limit` is at most 100.
- `OminitySdkProvider` takes `config` and optional `clients` instead of `sdk`.
- `createOminityBrowserSdk` → `createOminityPublicClient` / `createOminityUserClient`.
- `withoutRetries` and `OMINITY_NO_RETRIES` are gone; pass `{ retries: false }`.

## 7. Server code

| 2.x | 3.0 |
|---|---|
| `createOminitySdkGatewayRouteHandlers`, `OMINITY_SDK_GATEWAY_DEFAULT_RULES` | `createOminityProxyRouteHandlers` (no rules: Ominity authorizes each call) |
| `createOminityCommerceRouteHandlers` (`@ominity/next/commerce/server`) | gone |
| `createOminityCustomerAccountsRouteHandlers`, `resolveOminityActiveCustomerMembership`, `requireOminityActiveCustomerContext` (`@ominity/next/customer-accounts/server`) | gone; `createOminityCustomerAction` resolves the membership |
| `createOminityTrackingProxyRouteHandlers` (`@ominity/next/tracking/proxy`) | gone |
| `createOminityFormSubmitHandler`, `createOminityFormSubmitRouteHandler`, `createOminityFormUploadPresignRouteHandler`, `createOminityFormSubmissionUpdateRouteHandler` | gone; `FormRenderer` submits to the Channel API, or to your own `submitUrl` |
| `createOminityAuthLoginRouteHandler` and the other single auth route factories | `createOminityAuthRouteHandler(s)` |
| `createAuthClient` and the auth normalizers, `requestPasswordGrantToken` etc. | gone; the SDK's `client.auth` |
| `readOminityAuthSession(config)` | `getOminitySession()` |
| `createOminityUserAccessSdk`, `createOminityApiKeySdk` | `getOminityUserClient()`, `createOminityServerClient()` |
| `redirectIfOminitySignedIn(config, options)` | `redirectIfOminitySignedIn({ ...options, config? })` |
| `listOminitySocialProviders(config)` | `listOminitySocialProviders({ config?, language? })`, answers `{ id, name, icon }` |
| `createOminitySdkCache` (`@ominity/next/server`) | gone; `createOminityServerClient` keeps one base client per configuration |
| `handleOminitySocialLoginRedirect` (`@ominity/next/auth/proxy`) | gone |
| `next/auth` and `next/commerce` cookie helpers (`readAuthSessionCookie`, `writeCartIdCookie`, ...) | `readOminityCart`, `readOminityOrders` (`@ominity/next/commerce`), `readSessionCookie` (`@ominity/next/auth/server`) |
| `createCustomerAccountsClient` | gone; hooks or `useOminityCustomerSdk*` |

### Actions

`createOminityApiKeyAction`, `createOminityUserAction` and `createOminityCustomerAction` keep their names. Their
`config` is optional (`{ config?, siteUrl?, resolveLanguage?, customerCookieName?, cookieName? }`) and the context's
`sdk` is a `ChannelClient`. The user context has `sdk`, `session` and `language` (no `user`, `userId` or
`cookieStore`); the customer context adds `customerId` and `membership`. The active customer comes from the
`Ominity-Customer` request header or the `ominity_customer` cookie. Error codes are lower-case
(`missing_customer_permission`, `no_active_customer`, `customer.not_a_member`, `unauthenticated`).

## 8. CMS, previews and site support

- `createCmsClient({ config: { url, publishableKey }, language })` or `createCmsClient({ client })` instead of
  `createCmsClient({ sdk: { serverURL, security } })`; `endpoints` and `queryParamNames` are gone.
- `CmsClientRequestContext.channelId` is gone; `preview` takes the preview token.
- New `resolveRoute({ path, locale })` (`GET cms/routes/resolve`).
- The channel comes from `GET channel`, `channel/languages`, `channel/countries` and `channel/currencies` (was
  `/channels/current`). Languages have no `isActive`: the channel lists only its active ones. The default country is
  the channel's first country.
- `createOminitySiteSupport` config: `url`, `publishableKey`, `secretKey` replace `apiUrl`, `apiKey`, `channelId`
  (all default to the environment).
- `listAllCmsContentEntries(client, ...)` takes a `ChannelClient`.
- Draft mode: `createOminityDraftRouteHandlers({ config, verify, cookieName, ... })` verifies the `prv_…` token with
  `GET preview` and keeps it in `ominity_preview`; the `draftToken` shared secret is gone. Server code reads the token
  with `getOminityPreviewToken()`; `ominityPreviewRedirect(request)` sends `?ominityPreview=` links from `proxy.ts` to
  the draft route.

## 9. Forms

- `createFormsClient({ client } | { config })` instead of `{ baseUrl, apiKey, fetchImpl, endpoints }`; `getForms` is
  gone; new `upload({ formId, field, file })`.
- `FormRenderer` submits to the Channel API without a `submitUrl` (was `/api/forms/submit`); file fields upload at
  submit. `fileUploadUrl` is no longer used.
- `FileFieldValue.key` holds the storage key of the upload.
- A form's fields are in `form._embedded.formFields` (was `form._embedded.form_fields`), like every `_embedded` name
  of the Channel API.

## 10. Tracking

- `TrackingProvider` takes `config={{ url, publishableKey }}` (or uses `OminityProvider`'s) and posts
  `{ event, timestamp, visitorId, url, title, referrer, utm, metadata }` to `tracking/events`. Without
  `config` or `endpoint` it is off (the `/api/omt` default is gone).
- Events are no longer sent with `sendBeacon` (it cannot send the key header); `fetch` with `keepalive` is used.
- `buildTrackingProxyDebugSnapshot` and `withTrackingDebugHeaders` are gone.

## 11. Commerce helpers

- `CurrencyAmount` is the SDK's `Money` (`{ value, currency }`) with an optional legacy `amount`.
- `CommerceCookie*` types and `CartCookieOptions` are gone.
- The commerce events are unchanged.
