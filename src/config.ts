/**
 * The one place the package reads its Ominity configuration.
 *
 * | Variable | Where | What |
 * | --- | --- | --- |
 * | `OMINITY_URL` | server (and browser through `OminityProvider`) | The installation, e.g. `https://shop.example.test` |
 * | `OMINITY_PUBLISHABLE_KEY` | server and browser | The channel's publishable key (`pk_…`); names the channel |
 * | `OMINITY_SECRET_KEY` | server only | Optional secret channel key: forwards the visitor's IP and browser |
 * | `OMINITY_STOREFRONT_CLIENT_ID` | server | The channel's storefront OAuth client (public, no secret) |
 * | `OMINITY_SESSION_SECRET` | server | Encrypts the session cookie; at least 32 characters |
 *
 * There is no default URL: a missing `OMINITY_URL` is an error, not a silent call to someone else's installation.
 */

export interface OminityConfig {
  /** The installation URL (`https://shop.example.test`), without `/api`. */
  readonly url: string;
  /** The channel's publishable key (`pk_…`). Safe in a browser. */
  readonly publishableKey: string;
  /** The channel's secret key. Server only; never sent to the browser. */
  readonly secretKey?: string | undefined;
  /** The channel's storefront OAuth client id (public client, PKCE, no secret). */
  readonly storefrontClientId?: string | undefined;
  /** Encrypts the session cookie (at least 32 characters). */
  readonly sessionSecret?: string | undefined;
}

/** What the browser may know: the installation and the publishable key. */
export interface OminityPublicConfig {
  readonly url: string;
  readonly publishableKey: string;
}

export type OminityConfigInput = Partial<{ -readonly [K in keyof OminityConfig]: OminityConfig[K] | null }>;

export class OminityNextConfigurationError extends Error {
  override readonly name = "OminityNextConfigurationError";
}

type Env = Readonly<Record<string, string | undefined>>;

function processEnv(): Env {
  return typeof process === "object" && process !== null && typeof process.env === "object" ? process.env : {};
}

function clean(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** `https://shop.example.test/` and `https://shop.example.test/api` both become `https://shop.example.test`. */
export function normalizeOminityUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OminityNextConfigurationError(`OMINITY_URL is not a valid URL: ${value}`);
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/api(\/v1)?$/, "");
  return `${url.origin}${path}`;
}

/**
 * Reads `OMINITY_*` (server) with the `NEXT_PUBLIC_OMINITY_URL` / `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY` copies as a
 * fallback. Explicit `overrides` win; `null` clears a value.
 */
export function readOminityConfig(overrides: OminityConfigInput = {}, env: Env = processEnv()): OminityConfig {
  const pick = (key: keyof OminityConfig, ...names: string[]): string | undefined => {
    if (key in overrides) return clean(overrides[key] ?? undefined);
    for (const name of names) {
      const value = clean(env[name]);
      if (value) return value;
    }
    return undefined;
  };

  const url = pick("url", "OMINITY_URL", "NEXT_PUBLIC_OMINITY_URL");
  const publishableKey = pick("publishableKey", "OMINITY_PUBLISHABLE_KEY", "NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY");
  if (!url) {
    throw new OminityNextConfigurationError("OMINITY_URL is not set: the URL of the Ominity installation (https://shop.example.test).");
  }
  if (!publishableKey) {
    throw new OminityNextConfigurationError("OMINITY_PUBLISHABLE_KEY is not set: the channel's publishable key (pk_…).");
  }

  const secretKey = pick("secretKey", "OMINITY_SECRET_KEY");
  const storefrontClientId = pick("storefrontClientId", "OMINITY_STOREFRONT_CLIENT_ID");
  const sessionSecret = pick("sessionSecret", "OMINITY_SESSION_SECRET");

  return {
    url: normalizeOminityUrl(url),
    publishableKey,
    ...(secretKey ? { secretKey } : {}),
    ...(storefrontClientId ? { storefrontClientId } : {}),
    ...(sessionSecret ? { sessionSecret } : {}),
  };
}

/** The part of the configuration a browser may see; pass it to `OminityProvider` from a server component. */
export function getOminityPublicConfig(config: OminityConfig = readOminityConfig()): OminityPublicConfig {
  return { url: config.url, publishableKey: config.publishableKey };
}

/** The Channel API root of an installation (`https://shop.example.test/api/channel/v1`). */
export function channelApiBase(url: string): string {
  return `${normalizeOminityUrl(url)}/api/channel/v1`;
}
