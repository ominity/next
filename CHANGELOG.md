# Changelog

## 3.0.0 (unreleased)

Storefronts now run on the Channel API (`/api/channel/v1`). See [`docs/migration-3.0.md`](docs/migration-3.0.md)
for every change and how to upgrade.

### Release note

This version is built against local checkouts of `@ominity/api-typescript` 2.0 and `@ominity/api-module-forms` 2.0
(the `file:` links in `pnpm.overrides`). Remove the overrides, depend on the published `^2.0.0` releases and refresh
`pnpm-lock.yaml` before publishing; CI cannot install the `file:` links.

### Changed

- Settings come from `OMINITY_URL`, `OMINITY_PUBLISHABLE_KEY` (and their `NEXT_PUBLIC_` variants),
  `OMINITY_SECRET_KEY` (optional, server only), `OMINITY_STOREFRONT_CLIENT_ID` and `OMINITY_SESSION_SECRET`. No
  client secret and no channel id.
- The browser calls the Channel API directly with the publishable key for CMS reads, the cart, checkout, payment
  methods, forms and tracking.
- Calls that need the signed-in user go through a token-attaching proxy, `/api/ominity/*` → `/api/channel/v1/*`,
  which replaces the SDK gateway and its allow-list.
- Sign-in: password with MFA (methods with a hint of where the code goes), email code, passkey, sign-up with an emailed
  verification code, password reset (`token` and `uid` of the link), and hosted (by the channel's numeric id) and
  social (by the provider's key) sign-in with PKCE. Tokens are kept in an encrypted HttpOnly cookie and refreshed on the server; sign-out
  revokes them.
- The cart token is kept in the `ominity_cart` cookie and sent as `Ominity-Cart-Token`; checkout is idempotent;
  payments, issuers and shipping methods come from the Channel API.
- Customer accounts, teams, orders, invoices, payments, mandates, subscriptions and addresses use the Channel API's
  account and customer routes with `Ominity-Customer`.
- Forms submit to `extensions/forms/{form}/submissions` and upload files through `extensions/forms/{form}/uploads` (`mimeType`; the
  field's answer keeps the upload's storage `key`). A form's fields are in `_embedded.formFields` (was
  `_embedded.form_fields`).
- Payment method and issuer ids are numbers; team invitations need an `acceptUrl`; `CUSTOMER_PERMISSIONS` use the
  platform's permission names (`commerce.users.*`, `commerce.subscriptions.*`).
- Tracking posts `tracking/events` from the browser (`event`, `timestamp`, `visitorId`, `metadata`).
- Storefront previews use `prv_…` tokens, verified by `GET preview` and sent as `Ominity-Preview`.
- All models are those of `@ominity/api-typescript/channel`.
- Extension endpoints are called under `/extensions/` (for example `/api/channel/v1/extensions/bookings/...`).

### Added

- `readOminityConfig`, `createOminityServerClient`, `createOminityPublicClient`, `createOminityUserClient`,
  `getOminitySession`, `getOminityUserClient`.
- `useAuth().hostedSignInUrl`, `resendVerification`, `confirmEmailVerification`; `useUser().changePassword`;
  `useCustomerTeam`, `usePayments`, `useMandates`, `useOminityPublicSdk`; `useCheckout().issuers`, `getOrder`,
  `listPayments`.
- `createFormsClient().upload` and file uploads in `FormRenderer`.
- Consent fields in `FormRenderer`: a checkbox that is never ticked in advance; when it is ticked, Ominity subscribes
  the email address to the field's topics.
- `CmsClient.resolveRoute` (`cms/routes/resolve`).
- Usage-based billing in the customer account: usage so far this period and what it is expected to cost by the end
  of the period (`useUsage`, `useSubscriptionUsage`, with what the plan gives and what is left), spending limits the
  customer sets on the whole account or one subscription, with a warning and the choice to be notified or to stop
  (`useSpendingLimits`), the prepaid credit balance and its history (`useCredit`, `useCreditEntries`), buying credit
  (`useTopUps`, an order paid like any other) and automatic top-up (`useAutoTopUps`). Where usage-based billing is
  not installed, these hooks say so instead of failing. `useUsage` also tells which currencies the customer uses
  (or the channel's default one), so forms only offer those. Needs `@ominity/api-typescript` with metering support.

### Removed

- The SDK gateway, and the commerce, customer-accounts, forms and tracking route handlers.
- `@ominity/next/commerce/server`, `@ominity/next/customer-accounts/server`, `@ominity/next/tracking/proxy` and
  `@ominity/next/auth/proxy`.
- The legacy auth client (`createAuthClient`) and its token helpers, `createOminitySdkCache`, `withoutRetries`,
  `createCustomerAccountsClient`, `FormsClient.getForms`, subscription pausing and transitions.

### Development

- CI runs on pnpm: `pnpm install --frozen-lockfile`, lint, typecheck and test.
