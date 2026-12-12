import type { Customer } from "@ominity/api-typescript/channel";

import type { CustomerMembership, CustomerPermissionRequirement } from "./types.js";

/**
 * The customer permissions of the Channel API (the platform's `CustomerPermission` and the Subscriptions module's
 * `SubscriptionCustomerPermissions`). The `…Notify` ones decide who gets the emails.
 */
export const CUSTOMER_PERMISSIONS = {
  customerView: "commerce.customer.view",
  customerManage: "commerce.customer.manage",
  addressesView: "commerce.addresses.view",
  addressesManage: "commerce.addresses.manage",
  usersView: "commerce.users.view",
  usersManage: "commerce.users.manage",
  ordersView: "commerce.orders.view",
  ordersPlace: "commerce.orders.place",
  invoicesView: "commerce.invoices.view",
  invoicesNotify: "commerce.invoices.notify",
  paymentsView: "commerce.payments.view",
  paymentsManage: "commerce.payments.manage",
  paymentsNotify: "commerce.payments.notify",
  subscriptionsView: "commerce.subscriptions.view",
  subscriptionsManage: "commerce.subscriptions.manage",
  mandatesView: "commerce.mandates.view",
  mandatesManage: "commerce.mandates.manage",
  mandatesNotify: "commerce.mandates.notify",
  auditLogView: "commerce.audit_log.view",
} as const;

export type KnownCustomerPermission = typeof CUSTOMER_PERMISSIONS[keyof typeof CUSTOMER_PERMISSIONS];

type PermissionHolder = Pick<CustomerMembership, "isOwner" | "permissions">;

function requirements(input: CustomerPermissionRequirement): ReadonlyArray<string> {
  return typeof input === "string" ? [input] : input;
}

/**
 * Whether a membership has a permission. Owners have every permission; a membership whose permissions the API did
 * not tell (`permissions: null`) is allowed here and checked by the API on the call itself.
 */
export function hasCustomerPermission(membership: PermissionHolder | null | undefined, permission: string): boolean {
  if (!membership) return false;
  if (membership.isOwner || membership.permissions === null) return true;
  return membership.permissions.includes(permission);
}

export function hasEveryCustomerPermission(membership: PermissionHolder | null | undefined, required: CustomerPermissionRequirement): boolean {
  const list = requirements(required);
  return list.length === 0 ? Boolean(membership) : list.every((permission) => hasCustomerPermission(membership, permission));
}

export function hasAnyCustomerPermission(membership: PermissionHolder | null | undefined, required: CustomerPermissionRequirement): boolean {
  const list = requirements(required);
  return list.length === 0 ? Boolean(membership) : list.some((permission) => hasCustomerPermission(membership, permission));
}

export function findCustomerMembership(
  memberships: ReadonlyArray<CustomerMembership>,
  customerId: number | null | undefined,
): CustomerMembership | null {
  if (!Number.isInteger(customerId) || Number(customerId) <= 0) return null;
  return memberships.find((membership) => membership.customerId === customerId) ?? null;
}

export function selectCustomerMembership(
  memberships: ReadonlyArray<CustomerMembership>,
  preferredCustomerId?: number | null,
): CustomerMembership | null {
  return findCustomerMembership(memberships, preferredCustomerId) ?? memberships[0] ?? null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function permissionNames(value: unknown): ReadonlyArray<string> | null {
  if (!Array.isArray(value)) return null;
  return value.map((entry) => typeof entry === "string" ? entry : record(entry)?.name).filter((name): name is string => typeof name === "string");
}

/**
 * The user's membership of a customer from `GET account/customers`. It reads `membership` (or
 * `_embedded.membership`) with `isOwner`, `role` and `permissions`; without it, the owner is the customer's `ownerId`.
 */
export function customerMembership(customer: Customer, userId: number | null | undefined): CustomerMembership {
  const raw = customer as unknown as Record<string, unknown>;
  const membership = record(raw.membership) ?? record(record(raw._embedded)?.membership);
  const role = record(membership?.role);
  const isOwner = typeof membership?.isOwner === "boolean"
    ? membership.isOwner
    : userId !== null && userId !== undefined && customer.ownerId === userId;
  return {
    customerId: customer.id,
    customer,
    isOwner,
    role: role && typeof role.id === "number" && typeof role.name === "string" ? { id: role.id, name: role.name } : null,
    permissions: permissionNames(membership?.permissions ?? raw.permissions),
  };
}
