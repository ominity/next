"use client";

import type { ChannelClient, Page } from "@ominity/api-typescript/channel";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { OminityActionError } from "../actions/client.js";
import type { UseOminityMutationOptions, UseOminityMutationResult, UseOminityQueryResult } from "../actions/react.js";
import { readBrowserCookie, removeBrowserCookie, writeBrowserCookie } from "../react/browser-cookies.js";
import { useAuth } from "../react/auth.js";
import { toOminitySdkError } from "../sdk/errors.js";
import {
  useOminityClients,
  useOminitySdkMutation,
  useOminitySdkPaginatedQuery,
  useOminitySdkQuery,
  type OminitySdkPageContext,
  type OminitySdkQueryContext,
  type UseOminitySdkPaginatedQueryOptions,
  type UseOminitySdkPaginatedQueryResult,
  type UseOminitySdkQueryOptions,
} from "../sdk/react.js";
import { CustomerAccountsError } from "./errors.js";
import {
  customerMembership,
  hasAnyCustomerPermission,
  hasCustomerPermission,
  hasEveryCustomerPermission,
  selectCustomerMembership,
} from "./permissions.js";
import type {
  CreateCustomerAccountInput,
  CreateCustomerInvitationInput,
  CustomerAccountContext,
  CustomerAccountMutation,
  CustomerInvitation,
  CustomerMembership,
  CustomerPermissionRequirement,
  CustomerRole,
  CustomerUser,
  InvitationInfo,
  UpdateCustomerMemberRoleInput,
} from "./types.js";

export const DEFAULT_OMINITY_CUSTOMER_COOKIE = "ominity_customer";
const CUSTOMER_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface OminityCustomerAccountsProviderProps {
  readonly children: ReactNode;
  /** The cookie that remembers the active customer. Defaults to `ominity_customer`. */
  readonly cookieName?: string | undefined;
}

export interface OminityCustomerAccountsContextValue {
  readonly ready: boolean;
  readonly loading: boolean;
  readonly error: OminityActionError | null;
  readonly memberships: ReadonlyArray<CustomerMembership>;
  readonly activeCustomerId: number | null;
  readonly activeMembership: CustomerMembership | null;
  /** The user client acting for the active customer (`Ominity-Customer`), null without one. */
  readonly customerClient: ChannelClient | null;
  readonly pendingMutations: ReadonlySet<CustomerAccountMutation>;
  can(permission: string): boolean;
  canAll(required: CustomerPermissionRequirement): boolean;
  canAny(required: CustomerPermissionRequirement): boolean;
  isMutationPending(mutation: CustomerAccountMutation): boolean;
  clearError(): void;
  refreshContext(): Promise<CustomerAccountContext>;
  switchCustomer(customerId: number): Promise<CustomerAccountContext>;
  /** Creates a customer account owned by the user (when the channel allows self-service accounts) and switches to it. */
  createCustomer(input: CreateCustomerAccountInput): Promise<CustomerAccountContext>;
  /** What an invitation is for (customer, inviter, role); works signed out. */
  inspectInvitation(token: string): Promise<InvitationInfo>;
  /** Joins the customer of an invitation and switches to it. */
  acceptInvitation(token: string): Promise<CustomerAccountContext>;
}

const CustomerAccountsContext = createContext<OminityCustomerAccountsContextValue | null>(null);

function asCustomerAccountsError(error: unknown): OminityActionError {
  if (error instanceof CustomerAccountsError) {
    return new OminityActionError(error.message, error.status, error.code, error.details);
  }
  return toOminitySdkError(error);
}

/**
 * The customer accounts of the signed-in user (`GET account/customers`) and the active one, remembered in a cookie.
 * Part of `OminityProvider`.
 */
export function OminityCustomerAccountsProvider(props: OminityCustomerAccountsProviderProps) {
  const cookieName = props.cookieName ?? DEFAULT_OMINITY_CUSTOMER_COOKIE;
  const auth = useAuth();
  const clients = useOminityClients();
  const userId = auth.user?.id ?? null;
  const signedIn = auth.status === "authenticated";
  const [memberships, setMemberships] = useState<ReadonlyArray<CustomerMembership>>([]);
  const [activeCustomerId, setActiveCustomerId] = useState<number | null>(null);
  const [loadedFor, setLoadedFor] = useState<number | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<OminityActionError | null>(null);
  const [pendingMutations, setPendingMutations] = useState<ReadonlySet<CustomerAccountMutation>>(new Set());
  const generation = useRef(0);

  const choose = useCallback((list: ReadonlyArray<CustomerMembership>, preferred: number | null): CustomerAccountContext => {
    const active = selectCustomerMembership(list, preferred);
    const id = active?.customerId ?? null;
    setMemberships(list);
    setActiveCustomerId(id);
    if (id !== null) writeBrowserCookie(cookieName, String(id), CUSTOMER_COOKIE_MAX_AGE);
    else removeBrowserCookie(cookieName);
    return { memberships: list, activeCustomerId: id, activeMembership: active };
  }, [cookieName]);

  const load = useCallback(async (preferred?: number | null): Promise<CustomerAccountContext> => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const customers = [];
      for await (const customer of await clients.user.account.customers({ limit: 100 })) customers.push(customer);
      const list = customers.map((customer) => customerMembership(customer, userId));
      if (current !== generation.current) return { memberships: list, activeCustomerId: null, activeMembership: null };
      const remembered = Number(readBrowserCookie(cookieName));
      setError(null);
      setLoadedFor(userId);
      return choose(list, preferred ?? (Number.isInteger(remembered) ? remembered : null));
    } catch (caught) {
      const failure = asCustomerAccountsError(caught);
      if (current === generation.current) {
        setError(failure);
        setLoadedFor(userId);
      }
      throw failure;
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [choose, clients.user, cookieName, userId]);

  useEffect(() => {
    if (!auth.ready) return;
    if (!signedIn) {
      generation.current += 1;
      setMemberships([]);
      setActiveCustomerId(null);
      setLoadedFor(null);
      return;
    }
    void load().catch(() => undefined);
  }, [auth.ready, signedIn, load]);

  const mutate = useCallback(async <T,>(mutation: CustomerAccountMutation, action: () => Promise<T>): Promise<T> => {
    setPendingMutations((current) => new Set(current).add(mutation));
    setError(null);
    try {
      return await action();
    } catch (caught) {
      const failure = asCustomerAccountsError(caught);
      setError(failure);
      throw failure;
    } finally {
      setPendingMutations((current) => {
        const next = new Set(current);
        next.delete(mutation);
        return next;
      });
    }
  }, []);

  const activeMembership = memberships.find((membership) => membership.customerId === activeCustomerId) ?? null;
  const ready = auth.ready && (!signedIn || loadedFor === userId);

  const value = useMemo<OminityCustomerAccountsContextValue>(() => ({
    ready,
    loading,
    error,
    memberships,
    activeCustomerId,
    activeMembership,
    customerClient: activeCustomerId !== null ? clients.forCustomer(activeCustomerId) : null,
    pendingMutations,
    can: (permission) => hasCustomerPermission(activeMembership, permission),
    canAll: (required) => hasEveryCustomerPermission(activeMembership, required),
    canAny: (required) => hasAnyCustomerPermission(activeMembership, required),
    isMutationPending: (mutation) => pendingMutations.has(mutation),
    clearError: () => setError(null),
    refreshContext: () => load(activeCustomerId),
    switchCustomer: (customerId) => mutate("switch", async () => {
      if (!memberships.some((membership) => membership.customerId === customerId)) {
        throw new CustomerAccountsError("You are not a member of this customer account.", 403, "customer.not_a_member");
      }
      return choose(memberships, customerId);
    }),
    createCustomer: (input) => mutate("create", async () => {
      const customer = await clients.user.account.createCustomer({
        ...(input.type ? { type: input.type } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
      });
      return load(customer.id);
    }),
    inspectInvitation: (token) => clients.public.auth.invitation(token).catch((caught: unknown) => {
      throw asCustomerAccountsError(caught);
    }),
    acceptInvitation: (token) => mutate("acceptInvitation", async () => {
      const membership = await clients.user.account.acceptInvitation(token, { retries: false });
      return load(membership.customerId);
    }),
  }), [activeCustomerId, activeMembership, choose, clients, error, load, loading, memberships, mutate, pendingMutations, ready]);

  return <CustomerAccountsContext.Provider value={value}>{props.children}</CustomerAccountsContext.Provider>;
}

export function useOminityCustomerAccounts(): OminityCustomerAccountsContextValue {
  const value = useContext(CustomerAccountsContext);
  if (!value) throw new Error("useOminityCustomerAccounts must be used inside OminityProvider.");
  return value;
}

/** Whether the active membership has the permission(s). */
export function useCustomerPermission(required: CustomerPermissionRequirement, mode: "all" | "any" = "all"): boolean {
  const accounts = useOminityCustomerAccounts();
  return mode === "any" ? accounts.canAny(required) : accounts.canAll(required);
}

export interface CustomerPermissionBoundaryProps {
  readonly permission: CustomerPermissionRequirement;
  readonly mode?: "all" | "any" | undefined;
  readonly fallback?: ReactNode;
  readonly children: ReactNode;
}

/** Renders `children` only when the active membership has the permission(s). */
export function CustomerPermissionBoundary(props: CustomerPermissionBoundaryProps) {
  return <>{useCustomerPermission(props.permission, props.mode) ? props.children : (props.fallback ?? null)}</>;
}

export interface OminityCustomerSdkContext {
  readonly customerId: number;
}

export interface UseOminityCustomerSdkOptions {
  /** Only loads when the active customer membership has these permissions. */
  readonly permission?: CustomerPermissionRequirement | undefined;
  readonly permissionMode?: "all" | "any" | undefined;
}

function useActiveCustomer(options: UseOminityCustomerSdkOptions): { customerId: number | null; client: ChannelClient | null; enabled: boolean } {
  const accounts = useOminityCustomerAccounts();
  const allowed = !options.permission
    || (options.permissionMode === "any" ? accounts.canAny(options.permission) : accounts.canAll(options.permission));
  return {
    customerId: accounts.activeCustomerId,
    client: accounts.customerClient,
    enabled: accounts.ready && accounts.activeCustomerId !== null && allowed,
  };
}

/**
 * `useOminitySdkQuery` for the active customer: the client sends `Ominity-Customer`. Reloads when the customer is
 * switched and never returns the previous customer's data.
 */
export function useOminityCustomerSdkQuery<TData>(
  loader: (sdk: ChannelClient, context: OminitySdkQueryContext & OminityCustomerSdkContext) => Promise<TData>,
  options: Omit<UseOminitySdkQueryOptions<TData>, "client"> & UseOminityCustomerSdkOptions = {},
): UseOminityQueryResult<TData> {
  const { customerId, client, enabled } = useActiveCustomer(options);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const fallback = useOminityClients().user;

  return useOminitySdkQuery(
    (sdk, context) => loaderRef.current(sdk, { ...context, customerId: customerId as number }),
    { ...options, client: client ?? fallback, key: [customerId, options.key], enabled: (options.enabled ?? true) && enabled },
  );
}

/** `useOminitySdkPaginatedQuery` for the active customer (`Ominity-Customer`). */
export function useOminityCustomerSdkPaginatedQuery<TItem>(
  loader: (sdk: ChannelClient, context: OminitySdkPageContext & OminityCustomerSdkContext) => Promise<Page<TItem>>,
  options: Omit<UseOminitySdkPaginatedQueryOptions, "client"> & UseOminityCustomerSdkOptions = {},
): UseOminitySdkPaginatedQueryResult<TItem> {
  const { customerId, client, enabled } = useActiveCustomer(options);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const fallback = useOminityClients().user;

  return useOminitySdkPaginatedQuery(
    (sdk, context) => loaderRef.current(sdk, { ...context, customerId: customerId as number }),
    { ...options, client: client ?? fallback, key: [customerId, options.key], enabled: (options.enabled ?? true) && enabled },
  );
}

/** `useOminitySdkMutation` for the active customer (`Ominity-Customer`). */
export function useOminityCustomerSdkMutation<TInput, TResult>(
  action: (sdk: ChannelClient, input: TInput, context: OminityCustomerSdkContext) => Promise<TResult>,
  options: UseOminityMutationOptions<TResult> = {},
): UseOminityMutationResult<TInput, TResult> {
  const accounts = useOminityCustomerAccounts();
  const customerId = accounts.activeCustomerId;
  const actionRef = useRef(action);
  actionRef.current = action;
  const fallback = useOminityClients().user;

  return useOminitySdkMutation((sdk, input: TInput) => {
    if (customerId === null) {
      throw new CustomerAccountsError("No customer account is active.", 409, "no_active_customer");
    }
    return actionRef.current(sdk, input, { customerId });
  }, { ...options, client: accounts.customerClient ?? fallback });
}

/**
 * The team of the active customer: members, invitations and roles, and the changes to them
 * (`commerce.users.view` / `.manage`).
 */
export function useCustomerTeam(options: { readonly pageSize?: number | undefined } = {}) {
  const accounts = useOminityCustomerAccounts();
  const canView = accounts.can("commerce.users.view");
  const canManage = accounts.can("commerce.users.manage");
  const members = useOminityCustomerSdkPaginatedQuery<CustomerUser>(
    (sdk, { customerId, page, limit, signal }) => sdk.commerce.customers.users.list(customerId, { page, limit }, { signal }),
    { pageSize: options.pageSize, permission: "commerce.users.view" },
  );
  const invitations = useOminityCustomerSdkPaginatedQuery<CustomerInvitation>(
    (sdk, { customerId, page, limit, signal }) => sdk.commerce.customers.invitations.list(customerId, { page, limit }, { signal }),
    { pageSize: options.pageSize, permission: "commerce.users.manage" },
  );
  const roles = useOminityCustomerSdkQuery(
    async (sdk, { customerId, signal }) => (await sdk.commerce.customers.roles(customerId, { signal })).items as ReadonlyArray<CustomerRole>,
    { permission: "commerce.users.view" },
  );

  const invite = useOminityCustomerSdkMutation((sdk, input: CreateCustomerInvitationInput, { customerId }) =>
    sdk.commerce.customers.invitations.create(customerId, {
      email: input.email,
      roleId: input.roleId,
      acceptUrl: input.acceptUrl,
      ...(input.language ? { language: input.language } : {}),
    }), { onSuccess: async () => invitations.refresh() });
  const updateRole = useOminityCustomerSdkMutation((sdk, input: UpdateCustomerMemberRoleInput, { customerId }) =>
    sdk.commerce.customers.users.update(customerId, input.userId, { roleId: input.roleId }), { onSuccess: async () => members.refresh() });
  const removeMember = useOminityCustomerSdkMutation(async (sdk, userId: number, { customerId }) => {
    await sdk.commerce.customers.users.delete(customerId, userId);
  }, { onSuccess: async () => members.refresh() });
  const revokeInvitation = useOminityCustomerSdkMutation(async (sdk, invitationId: number, { customerId }) => {
    await sdk.commerce.customers.invitations.delete(customerId, invitationId);
  }, { onSuccess: async () => invitations.refresh() });

  return {
    canView,
    canManage,
    members,
    invitations,
    roles: roles.data ?? [],
    rolesLoading: roles.loading,
    invite: invite.execute,
    updateMemberRole: updateRole.execute,
    removeMember: removeMember.execute,
    revokeInvitation: revokeInvitation.execute,
    pending: invite.pending || updateRole.pending || removeMember.pending || revokeInvitation.pending,
    error: invite.error ?? updateRole.error ?? removeMember.error ?? revokeInvitation.error ?? null,
  };
}
