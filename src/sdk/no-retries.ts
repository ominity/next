import type { RequestOptions } from "@ominity/api-typescript/lib/sdks.js";

/**
 * Request options that turn the SDK's retries off. By default the SDK retries server errors and dropped connections
 * for up to 7.5 seconds, which is wrong for calls that must reach Ominity at most once: a retried code check counts as
 * another wrong code against Ominity's limit (5 in 15 minutes), and a retried send emails or texts another code.
 */
export const OMINITY_NO_RETRIES = { retries: { strategy: "none" } } as const satisfies RequestOptions;

/** `options` with retries off, unless they set their own retry policy. */
export function withoutRetries(options?: RequestOptions): RequestOptions {
  return options?.retries ? options : { ...options, ...OMINITY_NO_RETRIES };
}
