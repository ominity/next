import type {
  Address,
  Customer,
  CustomerGroup,
  CustomerInvitation,
  CustomerPermission,
  CustomerRole,
  CustomerUser,
  InvitationInfo,
  Invoice,
  Mandate,
  Order,
  Payment,
} from "@ominity/api-typescript/channel";

export type {
  Address,
  Customer,
  CustomerGroup,
  CustomerInvitation,
  CustomerPermission,
  CustomerRole,
  CustomerUser,
  InvitationInfo,
  Invoice,
  Mandate,
  Order,
  Payment,
};

/**
 * The signed-in user's place in a customer account, derived from `GET account/customers`.
 *
 * `permissions` is null when the API did not say (then the UI shows everything and the API decides each call).
 */
export interface CustomerMembership {
  readonly customerId: number;
  readonly customer: Customer;
  readonly isOwner: boolean;
  readonly role: { readonly id: number; readonly name: string } | null;
  readonly permissions: ReadonlyArray<string> | null;
}

export interface CustomerAccountContext {
  readonly memberships: ReadonlyArray<CustomerMembership>;
  readonly activeCustomerId: number | null;
  readonly activeMembership: CustomerMembership | null;
}

export type CustomerPermissionRequirement = string | ReadonlyArray<string>;

/** A self-service customer account (`POST account/customers`). */
export interface CreateCustomerAccountInput {
  readonly name: string;
  readonly type?: "company" | "person" | string | undefined;
  readonly [field: string]: unknown;
}

export interface CreateCustomerInvitationInput {
  readonly email: string;
  readonly roleId?: number | null | undefined;
  readonly [field: string]: unknown;
}

export interface UpdateCustomerMemberRoleInput {
  readonly userId: number;
  readonly roleId: number | null;
}

export type CustomerAccountMutation =
  | "switch"
  | "create"
  | "invite"
  | "updateRole"
  | "removeMember"
  | "revokeInvitation"
  | "acceptInvitation";
