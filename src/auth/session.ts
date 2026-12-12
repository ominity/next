/**
 * The signed-in user's tokens, sealed into an HttpOnly cookie (AES-256-GCM, key derived from
 * `OMINITY_SESSION_SECRET`). The browser never sees the tokens: route handlers read the cookie, refresh the tokens and
 * attach the access token to Channel API calls (decision C2 of the client plan).
 */

import { OminityNextConfigurationError } from "../config.js";

export interface OminitySession {
  readonly accessToken: string;
  readonly refreshToken?: string | undefined;
  /** When the access token expires (epoch milliseconds). */
  readonly expiresAt: number;
  /** The user, once known (`GET account`). */
  readonly userId?: number | undefined;
  /** When the user signed in (epoch milliseconds); kept across refreshes. */
  readonly signedInAt: number;
}

/** The token answer of `POST auth/token` (snake case, as the API sends it). */
export interface OminityTokenAnswer {
  readonly access_token: string;
  readonly refresh_token?: string | undefined;
  readonly expires_in?: number | undefined;
}

export const OMINITY_SESSION_MIN_SECRET_LENGTH = 32;
const SEAL_VERSION = "o3";
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function webCrypto(): Crypto {
  if (typeof globalThis.crypto?.subtle === "object") return globalThis.crypto;
  throw new OminityNextConfigurationError("The Web Crypto API is not available in this runtime.");
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** The AES key of a secret; cached per secret (bounded: a process has one or two secrets). */
function sealingKey(secret: string): Promise<CryptoKey> {
  if (secret.length < OMINITY_SESSION_MIN_SECRET_LENGTH) {
    throw new OminityNextConfigurationError(`OMINITY_SESSION_SECRET must be at least ${OMINITY_SESSION_MIN_SECRET_LENGTH} characters.`);
  }
  let key = keyCache.get(secret);
  if (!key) {
    if (keyCache.size > 8) keyCache.clear();
    key = (async () => {
      const crypto = webCrypto();
      const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ominity-next-session:${secret}`));
      return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    })();
    keyCache.set(secret, key);
  }
  return key;
}

/** Encrypts any JSON value: `o3.<iv>.<ciphertext>` (base64url). */
export async function sealOminityValue(value: unknown, secret: string): Promise<string> {
  const crypto = webCrypto();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealingKey(secret), plain));
  return `${SEAL_VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(cipher)}`;
}

/** Decrypts a value of {@link sealOminityValue}; null when it was tampered with, sealed with another secret or unreadable. */
export async function unsealOminityValue<T = unknown>(sealed: string | null | undefined, secret: string): Promise<T | null> {
  if (typeof sealed !== "string") return null;
  const [version, iv, cipher, extra] = sealed.split(".");
  if (version !== SEAL_VERSION || !iv || !cipher || extra !== undefined) return null;
  const key = await sealingKey(secret);
  try {
    const plain = await webCrypto().subtle.decrypt({ name: "AES-GCM", iv: base64UrlToBytes(iv) }, key, base64UrlToBytes(cipher));
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return null;
  }
}

/** A session from a token answer; a refresh keeps `signedInAt` and `userId` of the previous session. */
export function createOminitySession(
  tokens: OminityTokenAnswer,
  previous?: Pick<OminitySession, "signedInAt" | "userId" | "refreshToken"> | null,
  now: number = Date.now(),
): OminitySession {
  const lifetime = typeof tokens.expires_in === "number" && tokens.expires_in > 0 ? tokens.expires_in : DEFAULT_TOKEN_LIFETIME_SECONDS;
  const refreshToken = tokens.refresh_token ?? previous?.refreshToken;
  return {
    accessToken: tokens.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt: now + lifetime * 1000,
    ...(typeof previous?.userId === "number" ? { userId: previous.userId } : {}),
    signedInAt: previous?.signedInAt ?? now,
  };
}

/** True when the access token has expired, or expires within `skewMs`. */
export function isOminitySessionExpired(session: Pick<OminitySession, "expiresAt">, skewMs = 0, now: number = Date.now()): boolean {
  return !Number.isFinite(session.expiresAt) || now + skewMs >= session.expiresAt;
}

function isSession(value: unknown): value is OminitySession {
  const record = value as Partial<OminitySession> | null;
  return typeof record === "object" && record !== null
    && typeof record.accessToken === "string" && record.accessToken.length > 0
    && typeof record.expiresAt === "number" && typeof record.signedInAt === "number";
}

export function sealOminitySession(session: OminitySession, secret: string): Promise<string> {
  return sealOminityValue(session, secret);
}

export async function unsealOminitySession(sealed: string | null | undefined, secret: string): Promise<OminitySession | null> {
  const value = await unsealOminityValue(sealed, secret);
  return isSession(value) ? value : null;
}
