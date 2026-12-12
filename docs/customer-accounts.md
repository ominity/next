# Customer accounts and teams

A signed-in user belongs to one or more customer accounts (`GET account/customers`). A consumer with one personal
account and a business user with several work the same way. `OminityProvider` loads them and keeps one active; the
hooks read the active account's data through the `/api/ominity/*` proxy with the user's token and the
`Ominity-Customer` header:

- `useCustomer`, `usePermission`, `<Can>`: the active account and permission checks;
- `useOrders`, `useInvoices`, `usePayments`, `useMandates`, `useSubscriptions`, `useSubscription`, `useAddresses`: its
  resources;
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
