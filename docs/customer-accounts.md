# Customer accounts and teams

A signed-in user belongs to one or more customer accounts (`GET account/customers`). A consumer with one personal
account and a business user with several work the same way. `OminityProvider` loads them and keeps one active; the
hooks read the active account's data through the `/api/ominity/*` proxy with the user's token and the
`Ominity-Customer` header:

- `useCustomer`, `usePermission`, `<Can>`: the active account and permission checks;
- `useOrders`, `useInvoices`, `usePayments`, `useMandates`, `useSubscriptions`, `useSubscription`, `useAddresses`: its
  resources;
- `useUsage`, `useSubscriptionUsage`, `useSpendingLimits`, `useCredit`, `useCreditEntries`, `useTopUps`,
  `useAutoTopUps`: usage-based billing, see [Usage, spending limits and credit](#usage-spending-limits-and-credit);
- `useCustomerTeam`: members, invitations and roles.

Everything they return is an `@ominity/api-typescript/channel` model (`Customer`, `Order`, `Invoice`, `Subscription`,
`SubscriptionChange`, `Address`, ...). Anything without a hook is the SDK itself, see
[below](#anything-else-the-sdk).

## Setup

Nothing beyond `OminityProvider` and the routes of the [README](../README.md#quick-start). The active customer id is
kept in the `ominity_customer` cookie (`customerCookieName` on the provider). It is only a preference: Ominity checks
the membership on every call.

## `useCustomer`

| Member | |
| --- | --- |
| `ready`, `loading`, `error` | first load; later reloads and switches; the last failure |
| `memberships` | every `CustomerMembership` of the user: `{ customerId, customer, isOwner, role, permissions }` |
| `membership`, `customer`, `customerId` | the active one |
| `switchTo(customerId)`, `refresh()`, `create({ name, type? })` | |
| `can(permission)`, `canAll(permissions)`, `canAny(permissions)` | permission checks |

## Permissions

```tsx
import { Can, CUSTOMER_PERMISSIONS, usePermission } from "@ominity/next/react";

const canManageTeam = usePermission(CUSTOMER_PERMISSIONS.usersManage);

<Can permission={CUSTOMER_PERMISSIONS.ordersView} fallback={<p>No access.</p>}>
  <Orders />
</Can>
```

`CUSTOMER_PERMISSIONS` holds the names: `commerce.customer.view`/`.manage`, `commerce.users.view`/`.manage`,
`commerce.addresses.*`, `commerce.orders.view`/`.place`, `commerce.invoices.view`/`.notify`,
`commerce.payments.view`/`.manage`/`.notify`, `commerce.mandates.view`/`.manage`/`.notify`,
`commerce.subscriptions.view`/`.manage` and `commerce.audit_log.view`.

Owners can do everything. When Ominity does not say which permissions a membership has, the checks allow the action
and Ominity decides; the UI checks are a convenience, never the authorization.

## Orders, invoices, payments and mandates

```tsx
const orders = useOrders({ pageSize: 10 });
orders.items; orders.next(); await orders.cancel(order.id); await orders.payments(order.id);

const invoices = useInvoices();
await invoices.download(invoice); // saves the PDF
const pdf = await invoices.downloadPdf(invoice.id); // ArrayBuffer

const mandates = useMandates();
await mandates.revoke(mandate.id);
```

Lists are paginated like `useOminitySdkPaginatedQuery` (`items`, `page`, `next`, `previous`, `loadMore`, `refresh`).

## Subscriptions

```tsx
const subscriptions = useSubscriptions();
const options = await subscriptions.options(subscription.id);
const quote = await subscriptions.quoteChange(subscription.id, { toOfferId: 12 });
await subscriptions.confirmChange(subscription.id, quote.id);
await subscriptions.withdrawChange(subscription.id, change.id);

const cancellation = await subscriptions.quoteCancellation(subscription.id, "period_end");
await subscriptions.confirmCancellation(subscription.id, cancellation.id);
await subscriptions.revokeCancellation(subscription.id);
```

Changes and cancellations are quoted first; confirming sends the quote's id. `useSubscription(id)` reads one.

## Addresses

`useAddresses()`: `addresses`, `create(input)`, `update(id, input)`, `remove(id)`, `refresh()`.

## Usage, spending limits and credit

For customers on usage-based plans: what they used so far this period and what it is expected to cost by the end of
the period, what their plan gives them, the limits they set on their own spending, and prepaid credit.

```tsx
const { usage, available } = useUsage();
usage?.totals; // per currency: estimatedAmount (so far) and forecastAmount (expected by the period's end, or null)
usage?.subscriptions; // each subscription's current period
const { currencies } = useUsage(); // the currencies the customer uses, else the channel's default one

const subscription = useSubscriptionUsage(subscription.id);
subscription.usage; // the current period line by line, and the billed periods
subscription.entitlements; // per feature: limit, used, remaining, resetsAt
subscription.grants; // extra quantity on top of the plan

const limits = useSpendingLimits();
await limits.create({ currency: "EUR", amount: "200.00", warnAt: 80, onReach: "stop" }); // subscriptionId for one subscription
await limits.update(limit.id, { amount: "300.00" });
await limits.remove(limit.id);

const credit = useCredit(); // balances: balance, held and available per currency
const entries = useCreditEntries({ currency: "EUR" }); // the history, newest first

const topUps = useTopUps();
const topUp = await topUps.buy({ amount: "50.00", currency: "EUR" });
// topUp.orderId is an order: pay it like any other order, for example on your payment page.

const auto = useAutoTopUps();
await auto.save({ currency: "EUR", enabled: true, below: "10.00", amount: "50.00", monthlyLimit: "200.00" });
```

| Hook | Reading needs | Changing needs |
| --- | --- | --- |
| `useUsage`, `useSubscriptionUsage` | `commerce.subscriptions.view` | |
| `useSpendingLimits` | `commerce.invoices.view` | `commerce.payments.manage` (`canManage`) |
| `useCredit`, `useCreditEntries` | `commerce.invoices.view` | |
| `useTopUps` | `commerce.invoices.view` | `commerce.orders.place` (`canBuy`) |
| `useAutoTopUps` | `commerce.mandates.view` | `commerce.mandates.manage` (`canManage`) |

- Usage, limits and top-ups exist only where Ominity's usage-based billing is installed. Elsewhere these hooks report
  `available: false` (and no error): leave the section out. `isMeteringUnavailable(error)` tells the same of any
  error. Credit is always there.
- Offer only `currencies` in forms (spending limits, buying credit, automatic top-up): the currencies the customer
  uses, sorted. A customer that uses none yet (or a user who cannot read the overview) gets the channel's default
  currency. With one currency, show it as a label instead of a choice.
- Amounts and quantities are decimal strings (`"61.20"`) with a currency. Format them; do not calculate with them.
- Usage is an estimate: usage still arriving can change it, and limits are measured every few minutes. Show the
  amount as "so far" and the forecast as "expected by the end of the period".
- A limit with `onReach: "stop"` refuses usage that costs money once it is reached, until the period ends or the
  limit is raised or removed. `notify` only sends a notification. Setting a limit again for the same subscription (or
  the whole account) and currency changes it.
- Automatic top-up charges the customer's mandate; saving it is the customer's consent to these charges.

On the server, `createOminityCustomerAction` hands you the same client: `sdk.metering.*` and
`sdk.commerce.customers.credit()`.

## Team and invitations

```tsx
const team = useCustomerTeam();

team.members; team.invitations; team.roles;
await team.invite({
  email: "new.colleague@example.test",
  roleId: 3,
  acceptUrl: `${location.origin}/invitations/{token}`, // {token} becomes the invitation's token
});
await team.updateMemberRole({ userId: 9, roleId: 4 });
await team.removeMember(9);
await team.revokeInvitation(invitation.id);
```

`canView`/`canManage` follow `commerce.users.view`/`.manage`.

### Accepting an invitation

The invitation email links to a page of the site with the token. Show it with `inspectInvitation(token)` (public,
`GET auth/invitations/{token}`) and accept as the signed-in user with `acceptInvitation(token)`, both on
`useOminityCustomerAccounts()`. Accepting makes the new customer the active one.

## Anything else: the SDK

```tsx
import { useOminityCustomerSdkQuery } from "@ominity/next/react";

const groups = useOminityCustomerSdkQuery(
  (sdk, { customerId, signal }) => sdk.commerce.customers.groups(customerId, { signal }),
);
```

`useOminityCustomerSdkQuery`, `useOminityCustomerSdkPaginatedQuery` and `useOminityCustomerSdkMutation` hand the loader
a `ChannelClient` with the user's token and `Ominity-Customer`, plus the active `customerId`. They wait while no
customer is active.

On the server, `createOminityCustomerAction` (see [actions](actions.md)) does the same for a route of your own.
