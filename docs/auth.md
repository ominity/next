# Auth

Customers sign in to the storefront through the Channel API's storefront OAuth client: a **public** client (no
secret), identified by `OMINITY_STOREFRONT_CLIENT_ID`. Every flow that ends in tokens runs through the package's
`/api/auth/*` routes, so the access and refresh tokens never reach the browser: they are stored in the encrypted,
HttpOnly `ominity_session` cookie (AES-GCM with `OMINITY_SESSION_SECRET`). Calls that need the user go through the
`/api/ominity/*` proxy, which adds the token.

Steps that need no token (sending an email code, the passkey challenge, password reset, the provider list) go straight
from the browser to the Channel API with the publishable key.

## Setup

```bash
OMINITY_URL=https://shop.example.test
OMINITY_PUBLISHABLE_KEY=pk_...
NEXT_PUBLIC_OMINITY_URL=https://shop.example.test
NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY=pk_...
OMINITY_STOREFRONT_CLIENT_ID=...
OMINITY_SESSION_SECRET=<at least 32 random characters>
```

```ts
// app/api/[...ominity]/route.ts
import { createOminityRouteHandlers } from "@ominity/next/routes";

export const { GET, POST, PATCH, PUT, DELETE } = createOminityRouteHandlers({
  auth: {
    afterSignInPath: "/account",   // where hosted/social sign-in lands without a returnTo
    signInPath: "/auth/login",     // where a failed redirect sign-in lands, with ?authError=<code>
    mfaPath: "/auth/mfa",          // where a redirect sign-in that still needs MFA lands
  },
});
```

Only the auth routes on their own: `createOminityAuthRouteHandlers(config)` from `@ominity/next/auth/server` returns
`{ GET, POST }` for `app/api/auth/[...auth]/route.ts`.

Without `OMINITY_SESSION_SECRET` development falls back to a fixed secret with a warning; production refuses to start
a session.

### Routes

| Route | What |
|---|---|
| `GET me` (`session`) | the auth state; refreshes an expiring session |
| `POST login` | password sign-in; answers `mfa_required` when the account has MFA |
| `POST mfa/send`, `mfa/verify`, `mfa/recovery` | the second step |
| `POST email-code/verify` | sign in with an emailed code |
| `POST passkey/verify` | sign in with a passkey assertion |
| `POST register` | sign-up; signed in at once, or `verification_required` |
| `POST email-verification/confirm` | confirms the email address of a sign-up |
| `POST refresh` | refreshes the session now |
| `POST logout` | revokes the tokens at Ominity (`auth/sign-out`) and clears the cookie |
| `GET sign-in` | hosted sign-in on Ominity's page (PKCE) |
| `GET social/{provider}/start` | social sign-in (PKCE) |
| `GET callback` | the redirect URI of hosted and social sign-in |

Every `POST` is refused cross-site. The MFA token, the PKCE verifier and state, and a pending verification are kept
in a second encrypted cookie (`ominity_auth_flow`, ten minutes), never in the browser's JavaScript.

## Auth state

```ts
type OminityAuthState =
  | { status: "anonymous" }
  | { status: "authenticated"; user: Account; expiresAt: string }
  | { status: "mfa_required"; methods: string[]; email?: string }
  | { status: "verification_required"; email: string; expiresAt: string | null; resendAvailableAt: string | null };
```

`user` is the Channel API's `Account` (`GET account`).

## `useAuth`

```tsx
"use client";

import { useAuth } from "@ominity/next/react";

export function SignInForm() {
  const auth = useAuth();

  async function submit(email: string, password: string) {
    const state = await auth.signIn({ email, password });
    if (state.status === "mfa_required") {
      // show the second step: auth.mfaMethods ({ method, hint }), then auth.verifyMfa(method, code)
    }
  }
  // auth.status, auth.user, auth.ready, auth.pending, auth.error
}
```

| Member | What |
|---|---|
| `signIn({ email, password })` | password sign-in |
| `sendMfaCode(method)`, `verifyMfa(method, code)`, `verifyRecoveryCode(code)` | MFA at sign-in |
| `sendEmailCode(email, { redirectUrl })`, `verifyEmailCode({ email, code })` | passwordless sign-in by email code |
| `checkPasskeys(email)`, `signInWithPasskey({ email?, conditional?, signal? })` | passkeys |
| `register({ email, password?, firstName?, lastName?, language?, phone?, marketingTopics?, consentText?, redirectUrl? })` | sign-up |
| `resendVerification({ email })`, `confirmEmailVerification({ code, email? })` | email verification |
| `requestPasswordReset({ email, redirectUrl })`, `resetPassword({ token, uid, password })` | password reset |
| `listSocialProviders()`, `socialSignInUrl(provider, returnTo)` | social sign-in |
| `hostedSignInUrl(returnTo, { screen })` | hosted sign-in on Ominity's page |
| `signOut()`, `refresh()`, `setUser(account)` | session |

Failures reject with an `OminityActionError` (`status`, `code`, `message`, `details.fields`, `retryAfter`) and are kept
in `auth.error`.

## MFA at sign-in

A password sign-in on an account with MFA answers `{ status: "mfa_required", methods }`, where each method is
`{ method, hint }` (`hint` tells where an `sms` or `email` code goes, `•••• 56`); the MFA token Ominity gave stays in
the flow cookie. Send a code for `email`/`sms` with `sendMfaCode(method)`, then `verifyMfa(method, code)`, or
`verifyRecoveryCode(code)`. After ten minutes the flow cookie is gone and the user signs in again.

## Email codes

```ts
const { resendAvailableAt } = await auth.sendEmailCode(email, { redirectUrl: `${location.origin}/auth/code` });
await auth.verifyEmailCode({ email, code });
```

The email's link lands on `redirectUrl` with the email and code in the fragment; `readEmailCodeLink()` reads them, and
`useResendCountdown(resendAvailableAt)` counts down to the next send.

## Sign-up and email verification

Ominity's sign-up never answers tokens. When the channel needs no verification, `register(input)` signs in with the
password straight away. Otherwise it answers `verification_required`: the email holds a code, and
`confirmEmailVerification({ code })` confirms the address and signs the user in (the email defaults to the one of the
sign-up). An address that already had an account gets a sign-in code instead of a new account, and the answer is the
same, so nobody learns which addresses have an account.

## Passkeys

```ts
const { hasPasskeys } = await auth.checkPasskeys(email);
if (hasPasskeys) await auth.signInWithPasskey({ email });
```

The challenge comes from `POST auth/passkeys/challenge` with the page's origin; the assertion is verified through
`/api/auth/passkey/verify`. Use `{ conditional: true, signal }` for autofill sign-in. `passkeyErrorCode(error)` maps
errors to `PASSKEY_CANCELLED`, `PASSKEY_NOT_AVAILABLE`, `PASSKEY_RATE_LIMITED`,
`PASSKEY_REAUTHENTICATION_REQUIRED` or `PASSKEY_FAILED`.

## Password reset

```ts
await auth.requestPasswordReset({ email, redirectUrl: `${location.origin}/auth/reset` });
// on /auth/reset?token=...&uid=...
await auth.resetPassword({ token, uid, password });
```

## Social and hosted sign-in

Both are OAuth redirects with PKCE: the route creates the verifier and state, keeps them in the flow cookie, and
exchanges the code at `GET /api/auth/callback`.

```tsx
const providers = await auth.listSocialProviders(); // or listOminitySocialProviders() on the server
<a href={auth.socialSignInUrl(provider.provider, "/account")}>{provider.name}</a>

// Ominity's own sign-in page (all methods the channel allows):
<a href={auth.hostedSignInUrl("/account", { screen: "sign-up" })}>Sign in</a>
```

The hosted page lives at `/sign-in/{channel}/authorize` and takes the channel's numeric id (`auth.hostedSignInChannel`
in the config, else the key's channel). It opens on sign-in: `screen` is passed along, but Ominity ignores it today.

The callback URL (`{site}/api/auth/callback`) must be an allowed redirect URI of the storefront client. A failure lands
on `signInPath?authError=<code>` (`invalid_state`, `sign_in_expired`, `sign_in_cancelled`, `sign_in_failed` or the API's code); a sign-in that still needs
MFA lands on `mfaPath`.

## `useUser`

The signed-in account, through the proxy:

| Member | What |
|---|---|
| `update(input)` | `PATCH account` |
| `changePassword({ currentPassword, password })` | |
| `phoneVerified`, `sendPhoneCode()`, `verifyPhone(code)` | phone verification |
| `mfaMethods`, `enableMfa(method, { phone? })`, `confirmMfa(method, code)`, `disableMfa(method)`, `refreshMfa()` | MFA methods (`MfaMethod`: `method`, `isEnabled`, `details` with the authenticator's `qrCode`, `uri`, `secret`) |
| `recoveryCodes()`, `regenerateRecoveryCodes()` | recovery codes (masked, in full only when regenerated) |

## `usePasskeys`

`passkeys`, `addPasskey(name?)`, `renamePasskey(id, name)`, `removePasskey(id)`, `refresh()`.

## `useSignIns`

The account's recent sign-ins (`GET account/sign-ins`), paginated. `useLoginActivity` is an alias.

## Redirects after sign-in

`safeReturnTo(value, fallback)` lets only paths on this site through; `pathWithReturnTo(path, returnTo)` adds one.
On sign-in pages (server components):

```ts
import { redirectIfOminitySignedIn } from "@ominity/next/auth/server";

await redirectIfOminitySignedIn({ returnTo: searchParams.returnTo, home: "/account" });
```

## Server-side helpers

```ts
import { getOminitySession, getOminityUserClient } from "@ominity/next/auth/server";

const session = await getOminitySession();       // { userId, expiresAt, ... } or null
const client = await getOminityUserClient();     // ChannelClient with the user's token, or null
```

Server components cannot set cookies, so these treat an expired session as signed out; the browser's next call to
`/api/auth/me` or the proxy refreshes it. Refreshes are shared per refresh token, so concurrent requests rotate the
token once.

## Security

- Tokens live only in the encrypted HttpOnly cookie; the browser sees the user, never a token.
- The proxy sends the publishable key, never the secret key, and forwards only known headers.
- A token Ominity refuses (401) clears the session cookie.
- `POST` routes and proxy writes are refused cross-site.
- `returnTo` values are checked with `safeReturnTo`.
