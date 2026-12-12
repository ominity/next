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

import type { OminityActionError } from "../actions/client.js";
import {
  useOminityMutation,
  useOminityQuery,
  type UseOminityMutationOptions,
  type UseOminityMutationResult,
  type UseOminityQueryResult,
} from "../actions/react.js";
import type { OminityPublicConfig } from "../config.js";
import { readBrowserCookie } from "../react/browser-cookies.js";
import {
  createOminityPublicClient,
  createOminityUserClient,
  DEFAULT_OMINITY_PROXY_BASE_PATH,
} from "./client.js";
import { toOminitySdkError } from "./errors.js";

const DEFAULT_PAGE_SIZE = 20;
/** The Channel API answers at most 100 items per page. */
const MAX_PAGE_SIZE = 100;
export const DEFAULT_OMINITY_PREVIEW_COOKIE = "ominity_preview";

export interface OminityClients {
  readonly config: OminityPublicConfig;
  /** The Channel API with the publishable key, straight from the browser. */
  readonly public: ChannelClient;
  /** The Channel API through the token-attaching proxy (the signed-in user's calls). */
  readonly user: ChannelClient;
  /** The user client acting for a customer (`Ominity-Customer`); cached per customer. */
  forCustomer(customerId: number | string): ChannelClient;
  readonly proxyPath: string;
  readonly language: string | undefined;
}

const ClientsContext = createContext<OminityClients | null>(null);

export interface OminitySdkProviderProps {
  readonly children: ReactNode;
  /** `{ url, publishableKey }`; defaults to `NEXT_PUBLIC_OMINITY_URL` / `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY`. */
  readonly config?: OminityPublicConfig | undefined;
  /** The language of the page (`Accept-Language` on every call). */
  readonly language?: string | undefined;
  /** The currency to price in (`Ominity-Currency`). */
  readonly currency?: string | undefined;
  /** Where the token-attaching proxy is mounted. Defaults to `/api/ominity`. */
  readonly proxyPath?: string | undefined;
  /** The storefront preview token; defaults to the `ominity_preview` cookie set by the draft route. */
  readonly preview?: string | undefined;
  /** Ready clients (tests, custom setups). */
  readonly clients?: Partial<Pick<OminityClients, "public" | "user">> | undefined;
}

/** The public config from `NEXT_PUBLIC_OMINITY_URL` / `NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY` (inlined by Next). */
export function publicConfigFromEnv(): OminityPublicConfig | null {
  const url = typeof process === "object" ? process.env.NEXT_PUBLIC_OMINITY_URL : undefined;
  const publishableKey = typeof process === "object" ? process.env.NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY : undefined;
  return url && publishableKey ? { url, publishableKey } : null;
}

export function OminitySdkProvider(props: OminitySdkProviderProps) {
  const config = props.config ?? publicConfigFromEnv();
  if (!config) {
    throw new Error("OminityProvider needs `config` ({ url, publishableKey }) or NEXT_PUBLIC_OMINITY_URL and NEXT_PUBLIC_OMINITY_PUBLISHABLE_KEY.");
  }
  const proxyPath = (props.proxyPath ?? DEFAULT_OMINITY_PROXY_BASE_PATH).replace(/\/+$/, "");
  const [preview, setPreview] = useState<string | undefined>(props.preview);
  useEffect(() => {
    if (props.preview === undefined) setPreview(readBrowserCookie(DEFAULT_OMINITY_PREVIEW_COOKIE) || undefined);
  }, [props.preview]);

  const clients = useMemo<OminityClients>(() => {
    const context = {
      ...(props.language ? { language: props.language } : {}),
      ...(props.currency ? { currency: props.currency } : {}),
      ...(preview ? { preview } : {}),
    };
    const publicClient = props.clients?.public ?? createOminityPublicClient({ config, ...context });
    const userClient = props.clients?.user ?? createOminityUserClient({ config, proxyPath, ...context });
    const perCustomer = new Map<string, ChannelClient>();
    return {
      config,
      public: publicClient,
      user: userClient,
      proxyPath,
      language: props.language,
      forCustomer(customerId) {
        const key = String(customerId);
        let client = perCustomer.get(key);
        if (!client) {
          client = userClient.withContext({ customer: customerId });
          perCustomer.set(key, client);
        }
        return client;
      },
    };
    // The config object may be re-created on every render; its values decide.
  }, [config.url, config.publishableKey, props.language, props.currency, preview, proxyPath, props.clients?.public, props.clients?.user]);

  return <ClientsContext.Provider value={clients}>{props.children}</ClientsContext.Provider>;
}

/** Both browser clients and the public config. Needs `OminityProvider` (or `OminitySdkProvider`). */
export function useOminityClients(): OminityClients {
  const clients = useContext(ClientsContext);
  if (!clients) throw new Error("Ominity hooks must be used inside OminityProvider.");
  return clients;
}

/** The clients when inside `OminityProvider`, otherwise null (for components that also work without it). */
export function useOptionalOminityClients(): OminityClients | null {
  return useContext(ClientsContext);
}

/**
 * The signed-in user's client: the Channel API through the token-attaching proxy. Every SDK method works as
 * documented; calls without a signed-in user answer 401 on `user` routes.
 */
export function useOminitySdk(): ChannelClient {
  return useOminityClients().user;
}

/** The public client: the Channel API with the publishable key, straight from the browser. */
export function useOminityPublicSdk(): ChannelClient {
  return useOminityClients().public;
}

/** Reloads happen when this changes; compared by value. */
export type OminitySdkQueryKey = unknown;

function serializedKey(key: OminitySdkQueryKey): string {
  try {
    return JSON.stringify(key ?? null) ?? "null";
  } catch {
    throw new TypeError("An Ominity query key must be JSON-serializable.");
  }
}

async function sdkCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toOminitySdkError(error);
  }
}

/** Keeps a callback's latest version without changing its identity. */
function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export interface OminitySdkQueryContext {
  /** Pass on as `{ signal }` in the SDK call's options so a superseded request is cancelled. */
  readonly signal: AbortSignal;
}

export type OminitySdkQueryLoader<TData> = (sdk: ChannelClient, context: OminitySdkQueryContext) => Promise<TData>;

export interface UseOminitySdkQueryOptions<TData> {
  /** The values the loader depends on, e.g. `[subscriptionId]`. The query reloads when they change. */
  readonly key?: OminitySdkQueryKey;
  readonly enabled?: boolean | undefined;
  readonly initialData?: TData | undefined;
  readonly onError?: ((error: OminityActionError) => void) | undefined;
  /** `public` for the publishable-key client; `user` (default) for the proxy. */
  readonly client?: "user" | "public" | ChannelClient | undefined;
}

interface Keyed<TData> {
  readonly key: string;
  readonly data: TData;
}

function useClient(choice: UseOminitySdkQueryOptions<unknown>["client"]): ChannelClient {
  const clients = useOminityClients();
  if (choice === "public") return clients.public;
  if (choice && typeof choice === "object") return choice;
  return clients.user;
}

/**
 * Loads data with a browser client: loading and error state, cancellation, and a reload when `key` changes. Data of a
 * previous key is never returned.
 *
 * ```tsx
 * const { data, loading } = useOminitySdkQuery(
 *   (sdk, { signal }) => sdk.account.contactPreferences({ signal }),
 * );
 * ```
 */
export function useOminitySdkQuery<TData>(
  loader: OminitySdkQueryLoader<TData>,
  options: UseOminitySdkQueryOptions<TData> = {},
): UseOminityQueryResult<TData> {
  const sdk = useClient(options.client);
  const enabled = options.enabled ?? true;
  const key = serializedKey(options.key);
  const loaderRef = useLatest(loader);
  const onErrorRef = useLatest(options.onError);
  const initialKey = useRef(key);

  const keyedLoader = useCallback(async ({ signal }: { signal: AbortSignal }): Promise<Keyed<TData>> => ({
    key,
    data: await sdkCall(() => loaderRef.current(sdk, { signal })),
  }), [sdk, key, loaderRef]);
  const onError = useCallback((error: OminityActionError) => onErrorRef.current?.(error), [onErrorRef]);

  const query = useOminityQuery<Keyed<TData>>(keyedLoader, {
    enabled,
    onError,
    ...(typeof options.initialData !== "undefined" ? { initialData: { key: initialKey.current, data: options.initialData } } : {}),
  });
  const current = query.data?.key === key ? query.data : undefined;
  const settled = Boolean(current) || query.error !== null;

  return {
    data: current?.data,
    error: query.error,
    loading: enabled && (query.loading || !settled),
    ready: !enabled || (query.ready && settled),
    async refresh() {
      const result = await query.refresh();
      return result?.key === key ? result.data : undefined;
    },
  };
}

/**
 * Runs a write with a browser client, exposing `pending`, the result and the error.
 *
 * ```tsx
 * const rename = useOminitySdkMutation((sdk, input: { id: number; name: string }) => sdk.account.passkeys.rename(input.id, input.name));
 * ```
 */
export function useOminitySdkMutation<TInput, TResult>(
  action: (sdk: ChannelClient, input: TInput) => Promise<TResult>,
  options: UseOminityMutationOptions<TResult> & { readonly client?: UseOminitySdkQueryOptions<unknown>["client"] } = {},
): UseOminityMutationResult<TInput, TResult> {
  const sdk = useClient(options.client);
  const actionRef = useLatest(action);
  const onSuccessRef = useLatest(options.onSuccess);
  const onErrorRef = useLatest(options.onError);

  const run = useCallback(
    (input: TInput) => sdkCall(() => actionRef.current(sdk, input)),
    [sdk, actionRef],
  );
  const onSuccess = useCallback(async (result: TResult) => onSuccessRef.current?.(result), [onSuccessRef]);
  const onError = useCallback(async (error: OminityActionError) => onErrorRef.current?.(error), [onErrorRef]);

  return useOminityMutation(run, { onSuccess, onError });
}

export interface OminitySdkPageContext extends OminitySdkQueryContext {
  readonly page: number;
  readonly limit: number;
}

export type OminitySdkPageLoader<TItem> = (sdk: ChannelClient, context: OminitySdkPageContext) => Promise<Page<TItem>>;

export interface UseOminitySdkPaginatedQueryOptions {
  readonly key?: OminitySdkQueryKey;
  readonly enabled?: boolean | undefined;
  /** Items per page, 1–100. Defaults to 20. */
  readonly pageSize?: number | undefined;
  readonly initialPage?: number | undefined;
  /** `pages` shows one page at a time; `append` adds each next page to the list ("load more"). Defaults to `pages`. */
  readonly mode?: "pages" | "append" | undefined;
  readonly onError?: ((error: OminityActionError) => void) | undefined;
  readonly client?: UseOminitySdkQueryOptions<unknown>["client"];
}

export interface UseOminitySdkPaginatedQueryResult<TItem> {
  /** The current page, or every page loaded so far in `append` mode. */
  readonly items: ReadonlyArray<TItem>;
  readonly page: number;
  readonly pageSize: number;
  /** Total number of items, 0 until the first page is loaded. */
  readonly count: number;
  readonly totalPages: number;
  readonly hasNext: boolean;
  readonly hasPrevious: boolean;
  readonly loading: boolean;
  /** Loading a next page in `append` mode, while the earlier pages stay shown. */
  readonly loadingMore: boolean;
  readonly ready: boolean;
  readonly error: OminityActionError | null;
  setPage(page: number): void;
  next(): void;
  previous(): void;
  /** Loads the next page; in `append` mode it is added to `items`. */
  loadMore(): void;
  /** Reloads the current page, or in `append` mode starts again from the first page. */
  refresh(): Promise<void>;
}

interface PageResult<TItem> {
  readonly key: string;
  readonly page: number;
  readonly items: ReadonlyArray<TItem>;
  readonly count: number;
  readonly hasNext: boolean;
}

/**
 * Paginated lists with a browser client (the SDK's `Page`). While a next page loads the current one stays shown; a
 * change of `key` starts again from the first page and never shows the previous key's items.
 *
 * ```tsx
 * const orders = useOminitySdkPaginatedQuery(
 *   (sdk, { page, limit, signal }) => sdk.commerce.customers.orders(customerId, { page, limit }, { signal }),
 *   { key: [customerId], mode: "append" },
 * );
 * ```
 */
export function useOminitySdkPaginatedQuery<TItem>(
  loader: OminitySdkPageLoader<TItem>,
  options: UseOminitySdkPaginatedQueryOptions = {},
): UseOminitySdkPaginatedQueryResult<TItem> {
  const sdk = useClient(options.client);
  const enabled = options.enabled ?? true;
  const mode = options.mode ?? "pages";
  const pageSize = Math.min(Math.max(Math.trunc(options.pageSize ?? DEFAULT_PAGE_SIZE), 1), MAX_PAGE_SIZE);
  const initialPage = Math.max(Math.trunc(options.initialPage ?? 1), 1);
  const key = serializedKey([options.key, pageSize, mode, initialPage]);
  const loaderRef = useLatest(loader);
  const onErrorRef = useLatest(options.onError);

  const [position, setPosition] = useState({ key, page: initialPage, generation: 0 });
  const page = position.key === key ? position.page : initialPage;
  const generation = position.key === key ? position.generation : 0;
  const [loaded, setLoaded] = useState<{ key: string; generation: number; pages: ReadonlyMap<number, ReadonlyArray<TItem>> }>(
    { key, generation: 0, pages: new Map() },
  );

  const pageLoader = useCallback(async ({ signal }: { signal: AbortSignal }): Promise<PageResult<TItem>> => {
    const result = await sdkCall(() => loaderRef.current(sdk, { signal, page, limit: pageSize }));
    return {
      key: `${key}#${generation}`,
      page,
      items: result.items,
      count: result.count,
      hasNext: result.hasNextPage(),
    };
  }, [sdk, key, generation, page, pageSize, loaderRef]);
  const onError = useCallback((error: OminityActionError) => onErrorRef.current?.(error), [onErrorRef]);
  const query = useOminityQuery<PageResult<TItem>>(pageLoader, { enabled, onError });

  const current = query.data?.key === `${key}#${generation}` ? query.data : undefined;

  useEffect(() => {
    if (mode !== "append" || !current) return;
    setLoaded((previous) => {
      const pages = new Map(previous.key === key && previous.generation === generation ? previous.pages : []);
      pages.set(current.page, current.items);
      return { key, generation, pages };
    });
  }, [current, generation, key, mode]);

  const items = useMemo((): ReadonlyArray<TItem> => {
    if (mode !== "append") return current?.items ?? [];
    if (loaded.key !== key || loaded.generation !== generation) return [];
    const all: TItem[] = [];
    for (let index = initialPage; loaded.pages.has(index); index += 1) {
      all.push(...(loaded.pages.get(index) ?? []));
    }
    return all;
  }, [current, generation, initialPage, key, loaded, mode]);

  const hasNext = current?.hasNext ?? false;
  const hasPrevious = page > 1;
  const loading = enabled && (query.loading || (!current && query.error === null));
  const count = current?.count ?? 0;

  const setPage = useCallback((next: number) => {
    setPosition({ key, page: Math.max(Math.trunc(next), 1), generation });
  }, [generation, key]);
  const next = useCallback(() => {
    if (hasNext && !loading) setPage(page + 1);
  }, [hasNext, loading, page, setPage]);
  const previous = useCallback(() => {
    if (page > 1) setPage(page - 1);
  }, [page, setPage]);

  return {
    items,
    page,
    pageSize,
    count,
    totalPages: count > 0 ? Math.ceil(count / pageSize) : 0,
    hasNext,
    hasPrevious,
    loading,
    loadingMore: mode === "append" && loading && page > initialPage,
    ready: !enabled || (query.ready && (Boolean(current) || query.error !== null)),
    error: query.error,
    setPage,
    next,
    previous,
    loadMore: next,
    async refresh() {
      if (mode === "append") {
        setPosition({ key, page: initialPage, generation: generation + 1 });
        return;
      }
      await query.refresh().catch(() => undefined);
    },
  };
}
export { useOminityCustomerSdkMutation, useOminityCustomerSdkPaginatedQuery, useOminityCustomerSdkQuery } from "../customer-accounts/react.js";
