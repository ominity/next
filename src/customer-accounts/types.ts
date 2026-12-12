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
/** `POST account/customers`: a self-service customer the user owns (when the channel allows it). */
export interface CreateCustomerAccountInput {
  /** The company name; required for a business. */
  readonly name?: string | undefined;
  /** `business` (default) or `private`. */
  readonly type?: "business" | "private" | undefined;
}

/** `POST commerce/customers/{customer}/invitations`. */
export interface CreateCustomerInvitationInput {
  readonly email: string;
  /** A role the channel offers (`roles` of `useCustomerTeam()`). */
  readonly roleId: number;
  /**
   * The storefront's page for the invitation, on one of the channel's domains; `{token}` becomes the invitation's
   * token (`https://shop.example.com/invitations/{token}`).
   */
  readonly acceptUrl: string;
  /** The email's language; the request's by default. */
  readonly language?: string | undefined;
}

export interface UpdateCustomerMemberRoleInput {
  readonly userId: number;
  readonly roleId: number;
}

export type CustomerAccountMutation =
  | "switch"
  | "create"
  | "invite"
  | "updateRole"
  | "removeMember"
  | "revokeInvitation"
  | "acceptInvitation";
