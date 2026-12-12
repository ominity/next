import { ChannelClient, OminityApiError, type RequestSpec } from "@ominity/api-typescript/channel";

import { createCmsDebugLogger } from "./debug.js";
import { CmsClientError } from "./errors.js";
import { resolveApiLanguage } from "./market.js";
import { normalizeLocaleCode, parseLocaleCode, toLocaleCode } from "./locales/index.js";
import { defaultCmsNormalizers } from "./normalize.js";
import type {
  CmsChannel,
  CmsClient,
  CmsClientOptions,
  CmsClientRequestContext,
  CmsLocale,
  CmsResponseNormalizers,
} from "./types.js";

const DEFAULT_PAGE_INCLUDE = "content";
/** Route lists are read page by page; this many pages at most (100 routes each). */
const MAX_ROUTE_PAGES = 100;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function mergeNormalizers(input: Partial<CmsResponseNormalizers> | undefined): CmsResponseNormalizers {
  return {
    page: input?.page ?? defaultCmsNormalizers.page,
    routes: input?.routes ?? defaultCmsNormalizers.routes,
    menus: input?.menus ?? defaultCmsNormalizers.menus,
    locales: input?.locales ?? defaultCmsNormalizers.locales,
    channel: input?.channel ?? defaultCmsNormalizers.channel,
  };
}

function normalizePath(path: string): string {
  if (path.length === 0) {
    return "/";
  }

  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  if (withLeadingSlash === "/") {
    return "/";
  }

  return withLeadingSlash.replace(/\/+$/, "");
}

function pathToSlug(path: string): string {
  const normalizedPath = normalizePath(path);
  return normalizedPath === "/" ? "/" : normalizedPath.replace(/^\//, "");
}

function asNonEmptyString(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function embeddedItems(value: unknown, keys: ReadonlyArray<string>): ReadonlyArray<unknown> {
  if (Array.isArray(value)) {
    return value;
  }
  if (!isRecord(value)) {
    return [];
  }
  const embedded = isRecord(value._embedded) ? value._embedded : value;
  for (const key of keys) {
    const candidate = embedded[key];
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }
  return [];
}

function nextLink(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value._links)) {
    return undefined;
  }
  const next = value._links.next;
  return isRecord(next) && typeof next.href === "string" ? next.href : undefined;
}

function normalizeLocaleEntry(input: CmsLocale): CmsLocale {
  const normalizedCode = normalizeLocaleCode(input.code);
  const parsed = parseLocaleCode(normalizedCode);
  const country = input.country ?? parsed.country;

  return {
    code: normalizedCode,
    language: input.language.length > 0 ? input.language : parsed.language,
    ...(typeof country === "string" ? { country } : {}),
    ...(typeof input.label === "string" ? { label: input.label } : {}),
    ...(input.default === true ? { default: true } : {}),
  };
}

function mergeLocaleEntry(current: CmsLocale | undefined, incoming: CmsLocale): CmsLocale {
  const normalizedIncoming = normalizeLocaleEntry(incoming);
  if (!current) {
    return normalizedIncoming;
  }

  const normalizedCurrent = normalizeLocaleEntry(current);
  const language = normalizedIncoming.language || normalizedCurrent.language;
  const country = normalizedIncoming.country ?? normalizedCurrent.country;
  const label = normalizedIncoming.label ?? normalizedCurrent.label;
  const isDefault = normalizedIncoming.default === true || normalizedCurrent.default === true;

  return {
    code: normalizedIncoming.code,
    language,
    ...(typeof country === "string" ? { country } : {}),
    ...(typeof label === "string" ? { label } : {}),
    ...(isDefault ? { default: true } : {}),
  };
}

function localeFromChannelLanguage(language: CmsChannel["languages"][number]): CmsLocale {
  const normalizedLanguageCode = normalizeLocaleCode(language.code);
  const parsedLanguageCode = parseLocaleCode(normalizedLanguageCode);
  const localeCode = language.localeCode
    ? normalizeLocaleCode(language.localeCode)
    : normalizedLanguageCode;
  const parsedLocaleCode = parseLocaleCode(localeCode);
  const country = language.localeTerritory ?? parsedLocaleCode.country;

  return {
    code: localeCode,
    language: parsedLanguageCode.language,
    ...(typeof country === "string" ? { country } : {}),
    label: language.name,
    ...(language.default === true ? { default: true } : {}),
  };
}

function uniqueOrdered(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    if (value.length === 0 || seen.has(value)) {
      continue;
    }

    seen.add(value);
    result.push(value);
  }

  return result;
}

function channelLanguageCodes(channel: CmsChannel): ReadonlyArray<string> {
  const fromChannelLanguages = channel.languages
    .map((language) => parseLocaleCode(normalizeLocaleCode(language.code)).language)
    .filter((entry) => entry.length > 0);
  const fromCountries = channel.countries
    .map((country) => country.language)
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => parseLocaleCode(normalizeLocaleCode(entry)).language)
    .filter((entry) => entry.length > 0);
  const fromDefault = channel.defaultLanguageCode
    ? [parseLocaleCode(normalizeLocaleCode(channel.defaultLanguageCode)).language].filter((entry) => entry.length > 0)
    : [];

  return uniqueOrdered([
    ...fromChannelLanguages,
    ...fromCountries,
    ...fromDefault,
  ]);
}

function localesFromChannelCountry(
  country: CmsChannel["countries"][number],
  languages: ReadonlyArray<string>,
): ReadonlyArray<CmsLocale> {
  const normalizedCountryCode = country.code.toUpperCase();
  const languageList = languages.length > 0
    ? languages
    : country.language
      ? [parseLocaleCode(normalizeLocaleCode(country.language)).language].filter((entry) => entry.length > 0)
      : [];

  return languageList.map((language) => ({
    code: toLocaleCode({
      language,
      country: normalizedCountryCode,
    }),
    language,
    country: normalizedCountryCode,
  }));
}

function defaultLocaleCandidatesFromChannel(channel: CmsChannel): ReadonlyArray<string> {
  const candidates: string[] = [];
  const defaultLanguage = channel.defaultLanguageCode;
  const defaultCountry = channel.defaultCountryCode;

  if (defaultLanguage && defaultCountry) {
    const parsed = parseLocaleCode(normalizeLocaleCode(defaultLanguage));
    if (parsed.language.length > 0) {
      candidates.push(toLocaleCode({
        language: parsed.language,
        country: defaultCountry.toUpperCase(),
      }));
    }
  }

  if (defaultLanguage) {
    candidates.push(normalizeLocaleCode(defaultLanguage));
  }

  for (const language of channel.languages) {
    if (language.default === true) {
      candidates.push(normalizeLocaleCode(language.code));
    }
  }

  return candidates;
}

function applyDefaultLocale(
  locales: ReadonlyArray<CmsLocale>,
  candidates: ReadonlyArray<string>,
): ReadonlyArray<CmsLocale> {
  if (locales.length === 0) {
    return locales;
  }

  const normalizedCandidates = Array.from(
    new Set(candidates.map((candidate) => normalizeLocaleCode(candidate))),
  );

  let defaultCode: string | undefined;
  for (const candidate of normalizedCandidates) {
    if (locales.some((locale) => normalizeLocaleCode(locale.code) === candidate)) {
      defaultCode = candidate;
      break;
    }
  }

  if (!defaultCode) {
    const existingDefault = locales.find((locale) => locale.default === true);
    if (existingDefault) {
      defaultCode = normalizeLocaleCode(existingDefault.code);
    }
  }

  if (!defaultCode) {
    defaultCode = normalizeLocaleCode(locales[0]?.code ?? "en");
  }

  return locales.map((locale) => {
    const normalized = normalizeLocaleEntry(locale);
    const isDefault = normalizeLocaleCode(normalized.code) === defaultCode;

    return {
      code: normalized.code,
      language: normalized.language,
      ...(typeof normalized.country === "string" ? { country: normalized.country } : {}),
      ...(typeof normalized.label === "string" ? { label: normalized.label } : {}),
      ...(isDefault ? { default: true } : {}),
    };
  });
}

function mergeLocalesWithChannel(
  locales: ReadonlyArray<CmsLocale>,
  channel: CmsChannel,
): ReadonlyArray<CmsLocale> {
  const merged = new Map<string, CmsLocale>();
  const combinedChannelLanguages = channelLanguageCodes(channel);

  const channelLanguages = channel.languages.map((language) => parseLocaleCode(normalizeLocaleCode(language.code)).language);
  const hasChannelLanguageFilter = channelLanguages.length > 0;
  const allowedLanguages = new Set(channelLanguages.filter((language) => language.length > 0));

  for (const locale of locales) {
    const normalized = normalizeLocaleEntry(locale);
    const language = parseLocaleCode(normalized.code).language;

    if (hasChannelLanguageFilter && !allowedLanguages.has(language)) {
      continue;
    }

    merged.set(normalized.code, mergeLocaleEntry(merged.get(normalized.code), normalized));
  }

  for (const language of channel.languages) {
    const locale = localeFromChannelLanguage(language);
    merged.set(locale.code, mergeLocaleEntry(merged.get(locale.code), locale));
  }

  for (const country of channel.countries) {
    const countryLocales = localesFromChannelCountry(country, combinedChannelLanguages);
    for (const locale of countryLocales) {
      merged.set(locale.code, mergeLocaleEntry(merged.get(locale.code), locale));
    }
  }

  const withDefaults = applyDefaultLocale(
    Array.from(merged.values()),
    defaultLocaleCandidatesFromChannel(channel),
  );

  return withDefaults;
}

export function createCmsClient(options: CmsClientOptions): CmsClient {
  const client = options.client ?? (() => {
    if (!options.config) {
      throw new CmsClientError("createCmsClient needs `client` or `config` ({ url, publishableKey }).");
    }
    return new ChannelClient({
      baseUrl: options.config.url,
      key: options.config.secretKey ?? options.config.publishableKey,
      ...(options.language ? { language: options.language } : {}),
      ...(options.fetcher ? { fetcher: options.fetcher } : {}),
    });
  })();
  const normalizers = mergeNormalizers(options.normalizers);
  const debug = createCmsDebugLogger(options.debug, "cms-client");

  const contextual = (input: CmsClientRequestContext): ChannelClient => {
    const language = resolveApiLanguage(input.locale);
    const preview = typeof input.preview === "string" && input.preview.length > 0 ? input.preview : undefined;
    return language || preview
      ? client.withContext({ ...(language ? { language } : {}), ...(preview ? { preview } : {}) })
      : client;
  };

  /** A GET returning the raw answer, or null for a 404. */
  const get = async (
    input: CmsClientRequestContext,
    path: string,
    query: RequestSpec["query"] = {},
  ): Promise<unknown> => {
    debug.emit("debug", "Requesting CMS endpoint", { path, query });
    try {
      return await contextual(input).request<unknown>({
        method: "GET",
        path,
        query,
        ...(input.requestId ? { options: { headers: { "X-Request-Id": input.requestId } } } : {}),
      });
    } catch (error) {
      if (error instanceof OminityApiError && error.status === 404) {
        return null;
      }
      debug.emit("error", "CMS request failed", { path, query, error });
      throw new CmsClientError("CMS request failed", { cause: error, details: { endpoint: path, query } });
    }
  };

  /** Every item of a list, following `_links.next`. */
  const getAll = async (
    input: CmsClientRequestContext,
    path: string,
    keys: ReadonlyArray<string>,
    query: RequestSpec["query"] = {},
  ): Promise<ReadonlyArray<unknown>> => {
    const items: unknown[] = [];
    let page = await get(input, path, { limit: 100, ...query });
    for (let index = 0; page !== null && index < MAX_ROUTE_PAGES; index += 1) {
      items.push(...embeddedItems(page, keys));
      const next = nextLink(page);
      if (!next) break;
      page = await get(input, next);
    }
    return items;
  };

  const fetchChannel = async (input: CmsClientRequestContext = {}): Promise<CmsChannel | null> => {
    const channel = await get(input, "channel");
    if (!isRecord(channel)) {
      return null;
    }
    const [languages, countries, currencies] = await Promise.all([
      getAll(input, "channel/languages", ["languages"]),
      getAll(input, "channel/countries", ["countries"]),
      getAll(input, "channel/currencies", ["currencies"]),
    ]);
    const isDefault = (entry: unknown) => isRecord(entry) && entry.isDefault === true;
    const raw = {
      ...channel,
      languages,
      countries,
      currencies,
      defaultLanguage: languages.find(isDefault),
      // Countries carry no id; the channel's first country stands in for its default one.
      defaultCountry: countries[0],
      defaultCurrency: currencies.find(isDefault),
      _embedded: { domains: Array.isArray(channel.domains) ? channel.domains : [] },
    };
    const normalized = normalizers.channel(raw);
    debug.emit("debug", "Normalized CMS channel", {
      channelId: normalized.id,
      identifier: normalized.identifier,
      languages: normalized.languages.map((language) => language.code),
    });
    return normalized;
  };

  return {
    client,
    ...(typeof options.language === "string" ? { sdkLanguage: options.language } : {}),

    async getPageByPath(input) {
      const include = asNonEmptyString(input.include) ?? DEFAULT_PAGE_INCLUDE;
      const payload = await get(input, "cms/pages", { "filter[slug]": pathToSlug(input.path), include, limit: 1 });
      if (payload === null) {
        return null;
      }
      const pages = embeddedItems(payload, ["pages", "items", "data"]);
      const first = pages[0] ?? (isRecord(payload) && !isRecord(payload._embedded) ? payload : undefined);
      if (!first) {
        debug.emit("info", "CMS page not found", { path: input.path, locale: input.locale });
        return null;
      }
      const page = normalizers.page(first);
      debug.emit("debug", "Normalized CMS page", { pageId: page.id, path: page.path });
      return page;
    },

    async getRoutes(input = {}) {
      const routes = await getAll(input, "cms/routes", ["routes", "items"], input.include ? { include: input.include } : {});
      return normalizers.routes({ _embedded: { routes } });
    },

    async resolveRoute(input) {
      const payload = await get(input, "cms/routes/resolve", { path: normalizePath(input.path) });
      if (!isRecord(payload)) {
        return null;
      }
      // The route resource, with the page in `_embedded.page`.
      const embeddedPage = isRecord(payload._embedded) ? payload._embedded.page : undefined;
      const route = isRecord(payload.route)
        ? { ...payload.route, ...(payload.page ? { page: payload.page } : {}) }
        : { ...payload, ...(embeddedPage !== undefined ? { page: embeddedPage } : {}) };
      return normalizers.routes({ _embedded: { routes: [route] } })[0] ?? null;
    },

    async getMenus(input = {}) {
      const query: Record<string, string> = { include: input.include ?? "rendered" };
      if (input.key) {
        query["filter[identifier]"] = input.key;
      }
      const menus = await getAll(input, "cms/menus", ["menus", "items"], query);
      return normalizers.menus({ _embedded: { menus } });
    },

    async getLocales(input = {}) {
      let channel: CmsChannel | null = null;
      try {
        channel = await fetchChannel(input);
      } catch (error) {
        debug.emit("warn", "Unable to fetch channel while resolving locales", { error });
      }
      return channel ? mergeLocalesWithChannel([], channel) : [];
    },

    getChannel(input = {}) {
      return fetchChannel(input);
    },
  };
}
