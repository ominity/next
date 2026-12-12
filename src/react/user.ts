"use client";

import type { Account, MfaMethod, RecoveryCode, SignInActivity, UpdateAccountInput } from "@ominity/api-typescript/channel";
import { useCallback, useState } from "react";

import type { OminityActionError } from "../actions/client.js";
import { toOminitySdkError } from "../sdk/errors.js";
import {
  useOminitySdk,
  useOminitySdkPaginatedQuery,
  useOminitySdkQuery,
  type UseOminitySdkPaginatedQueryOptions,
} from "../sdk/react.js";
import { useAuth } from "./auth.js";

const NO_RETRIES = { retries: false } as const;

/**
 * The signed-in user's own settings: profile, password, phone number, MFA methods and recovery codes (`account/…`
 * through the token-attaching proxy).
 */
export function useUser() {
  const auth = useAuth();
  const sdk = useOminitySdk();
  const signedIn = auth.status === "authenticated";
  const userId = auth.user?.id ?? null;
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<OminityActionError | null>(null);
  const mfa = useOminitySdkQuery(
    (client, { signal }) => client.account.mfaMethods.list({ signal }),
    { key: [userId], enabled: signedIn },
  );

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    if (!signedIn) throw toOminitySdkError({ message: "You must be signed in.", status: 401, code: "unauthenticated" });
    setPending((count) => count + 1);
    setError(null);
    try {
      return await action();
    } catch (caught) {
      const failure = toOminitySdkError(caught);
      setError(failure);
      throw failure;
    } finally {
      setPending((count) => count - 1);
    }
  }, [signedIn]);

  const withMfaRefresh = <T,>(action: () => Promise<T>) => run(async () => {
    const result = await action();
    await mfa.refresh();
    await auth.refresh();
    return result;
  });

  return {
    user: auth.user,
    ready: auth.ready,
    pending: pending > 0,
    error,
    /**
     * Changes profile fields. `phone` takes an international number (`+32470123456`; `null` removes it); a changed
     * number is unverified until `verifyPhone()`.
     */
    update: (input: UpdateAccountInput): Promise<Account> => run(async () => {
      const user = await sdk.account.update(input);
      auth.setUser(user);
      return user;
    }),
    /**
     * Changes the password and signs out the user's other sessions. Needs the current password when the account has
     * one; an account without one (it signed up with codes or passkeys) needs a sign-in of the last 10 minutes.
     */
    changePassword: (input: { readonly currentPassword?: string | undefined; readonly password: string }): Promise<void> => run(async () => {
      await sdk.account.changePassword({ ...input }, NO_RETRIES);
    }),
    /** Whether the user's phone number is verified (`user.phoneVerifiedAt`). */
    phoneVerified: Boolean(auth.user?.phone && auth.user?.phoneVerifiedAt),
    /** Texts a code to the user's phone number; answers when the code expires. */
    sendPhoneCode: (): Promise<{ readonly expiresAt: string }> => run(async () => {
      const sent = await sdk.account.sendPhoneVerification(NO_RETRIES);
      return { expiresAt: sent.expiresAt };
    }),
    /** Confirms the texted code: the phone number is verified and the signed-in user is reloaded. */
    verifyPhone: (code: string): Promise<Account> => run(async () => {
      await sdk.account.verifyPhone({ code }, NO_RETRIES);
      const user = await sdk.account.get();
      auth.setUser(user);
      return user;
    }),
    /**
     * The account's two-factor methods (`authenticator`, `email`, `sms`): the ones it has (on, or being set up) and
     * the ones it can add (`isEnabled: false`).
     */
    mfaMethods: (mfa.data?.items ?? []) as ReadonlyArray<MfaMethod>,
    mfaLoading: mfa.loading,
    /**
     * Starts enabling a method: `authenticator` answers `details` (`qrCode`, `uri`, `secret`); `email` and `sms` send a
     * code (`sms` needs `{ phone }`, international format). Confirm with a code from the method (`confirmMfa`).
     * Needs a sign-in of the last 10 minutes (else `account.reauthentication_required`).
     */
    enableMfa: (method: string, input: { readonly phone?: string | undefined } = {}): Promise<MfaMethod> => withMfaRefresh(() =>
      sdk.account.mfaMethods.enable(method, input.phone ? { phone: input.phone } : {}, NO_RETRIES)),
    /** Confirms a method being enabled with a code from it. */
    confirmMfa: (method: string, code: string): Promise<MfaMethod> => withMfaRefresh(() =>
      sdk.account.mfaMethods.confirm(method, { code }, NO_RETRIES)),
    /** Turns a method off. */
    disableMfa: (method: string): Promise<void> => withMfaRefresh(async () => {
      await sdk.account.mfaMethods.disable(method, NO_RETRIES);
    }),
    /** The recovery codes, masked (only their last two characters); used ones have `usedAt`. */
    recoveryCodes: (): Promise<ReadonlyArray<RecoveryCode>> => run(async () => (await sdk.account.recoveryCodes()).items),
    /** Replaces the recovery codes and returns the new ones in full (the only time they are). Needs a recent sign-in. */
    regenerateRecoveryCodes: (): Promise<ReadonlyArray<RecoveryCode>> => run(async () =>
      (await sdk.account.regenerateRecoveryCodes(NO_RETRIES))._embedded.user_recovery_codes),
    refreshMfa: mfa.refresh,
  };
}

/** The signed-in user's sign-ins (`account/sign-ins`), newest first. */
export function useSignIns(options: Omit<UseOminitySdkPaginatedQueryOptions, "key" | "client"> = {}) {
  const auth = useAuth();
  const userId = auth.user?.id ?? null;
  return useOminitySdkPaginatedQuery<SignInActivity>(
    (client, { page, limit, signal }) => client.account.signIns({ page, limit, sort: "-createdAt" }, { signal }),
    { ...options, key: [userId], enabled: (options.enabled ?? true) && auth.status === "authenticated" },
  );
}

/** @deprecated Renamed to `useSignIns`. */
export const useLoginActivity = useSignIns;
