/** The email and 6-digit code from an emailed code link, when the link carried them. */
export interface OminityEmailCodeLink {
  readonly email: string | null;
  readonly code: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Reads the email and code from the link in Ominity's code emails (`emailCodePath#email=…&code=…`). They are in the
 * fragment, which browsers don't send to the server, so the verify page reads them here, prefills the code and lets
 * the user confirm it; the link itself never signs anyone in. Afterwards take the code out of the address bar:
 * `history.replaceState(null, "", location.pathname + location.search)`.
 */
export function readEmailCodeLink(hash: string = typeof window === "undefined" ? "" : window.location.hash): OminityEmailCodeLink {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const email = params.get("email")?.trim().toLowerCase() ?? "";
  const code = params.get("code")?.replace(/\D/g, "").slice(0, 6) ?? "";

  return {
    email: EMAIL.test(email) ? email : null,
    code: code.length === 6 ? code : null,
  };
}
