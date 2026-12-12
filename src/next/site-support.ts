import type { HTTPClient } from "@ominity/api-typescript/channel";

import { readOminityConfig } from "../config.js";

import {
  createCmsClient,
  createCmsLinkResolver,
  createRoutingConfig,
  matchLocaleFromSegments,
  normalizeLocaleCode,
  parseLocaleCode,
  toLocaleCode,
  type CmsCanonicalRedirectPolicy,
  type CmsChannel,
  type CmsClient,
  type CmsGetMenusInput,
  type CmsGetPageByPathInput,
  type CmsGetRoutesInput,
  type CmsLinkResolver,
  type CmsLocale,
  type CmsLocaleSegmentStrategy,
  type CmsMenu,
  type CmsPage,
  type CmsResolveRouteInput,
  type CmsResponseNormalizers,
  type CmsRoute,
  type CmsRouteLinkResolver,
  type CmsRoutingConfig,
  type StringLinkStrategy,
} from "../cms/index.js";
import {
  createOminityDevToolChannelInfo,
  getCachedOminityDebugFetcher,
  getCachedOminityDebugHttpClient,
  type OminityDebugChannelInfo,
  type OminityDebugSource,
} from "../debug/index.js";

const DEFAULT_LOCALE_COOKIE_NAME = "ominity_locale";
const DEFAULT_COUNTRY_COOKIE_NAME = "ominity_country";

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

function splitPath(path: string): ReadonlyArray<string> {
  return normalizePath(path).split("/").filter((segment) => segment.length > 0);
}

function removeBasePath(path: string, basePath: string): string {
  if (basePath.length === 0 || basePath === "/") {
    return normalizePath(path);
  }

  const normalizedPath = normalizePath(path);
  const normalizedBasePath = normalizePath(basePath);

  if (normalizedPath === normalizedBasePath) {
    return "/";
  }

  if (normalizedPath.startsWith(`${normalizedBasePath}/`)) {
    return normalizePath(normalizedPath.slice(normalizedBasePath.length));
  }

  return normalizedPath;
}

function asNonEmpty(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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

function toSdkLanguage(locale: string | undefined): string | undefined {
  if (typeof locale !== "string") {
    return undefined;
  }

  const language = parseLocaleCode(normalizeLocaleCode(locale)).language;
  return language.length > 0 ? language : undefined;
}

function defaultFetcher(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (typeof init === "undefined") {
    return fetch(input);
  }

  return fetch(input, init);
}

function normalizeConfiguredLocales(
  locales: ReadonlyArray<CmsLocale>,
  fallbackLocale: string,
): ReadonlyArray<CmsLocale> {
  const normalizedFallbackLocale = normalizeLocaleCode(fallbackLocale);
  const parsedFallbackLocale = parseLocaleCode(normalizedFallbackLocale);
  const source = locales.length > 0
    ? locales
    : [{
        code: normalizedFallbackLocale,
        language: parsedFallbackLocale.language || "en",
        default: true,
      }];

  const normalized = source.map((locale) => {
    const code = normalizeLocaleCode(locale.code);
    const parsed = parseLocaleCode(code);
    const country = locale.country ?? parsed.country;

    return {
      code,
      language: parsed.language || locale.language || "en",
      ...(country ? { country: country.toUpperCase() } : {}),
      ...(typeof locale.label === "string" ? { label: locale.label } : {}),
      ...(locale.default === true ? { default: true } : {}),
    };
  });

  const explicitDefault = normalized.find((locale) => locale.default === true)?.code;
  const defaultCode = explicitDefault ?? normalized[0]?.code ?? normalizeLocaleCode(fallbackLocale);

  return normalized.map((locale) => ({
    ...locale,
    ...(locale.code === defaultCode ? { default: true } : {}),
  }));
}

export interface OminitySiteSupportConfig {
  /** The installation URL; defaults to `OMINITY_URL`. */
  readonly url?: string;
  /** Defaults to `OMINITY_PUBLISHABLE_KEY`. */
  readonly publishableKey?: string;
  /** Server only; defaults to `OMINITY_SECRET_KEY`. Used for CMS reads when set. */
  readonly secretKey?: string;
  readonly debugLogs?: boolean;
  readonly devTool?: boolean;
  readonly debugBar?: boolean;
  readonly defaultLocale?: string;
  readonly locales?: ReadonlyArray<CmsLocale>;
  readonly localeSegmentStrategy: CmsLocaleSegmentStrategy;
  readonly canonicalRedirectPolicy: CmsCanonicalRedirectPolicy;
  readonly stringLinkStrategy: StringLinkStrategy;
  readonly trailingSlash: boolean;
  readonly basePath: string;
  readonly homeLocaleRedirectCookieName?: string;
}

export interface OminityChannelContext {
  readonly id?: string;
  readonly identifier?: string;
  readonly defaultLocale: string;
  readonly defaultCountry?: string;
  readonly defaultCurrency?: string;
  readonly locales: ReadonlyArray<CmsLocale>;
  readonly languages: ReadonlyArray<string>;
  readonly countries: ReadonlyArray<string>;
  readonly countryCurrencyMap: Readonly<Record<string, string>>;
  readonly currencies: ReadonlyArray<string>;
}

export type OminityLocaleVariant = CmsLocaleSegmentStrategy;

export interface ResolveLocaleForVariantInput {
  readonly variant: OminityLocaleVariant;
  readonly localeSegment?: string;
  readonly countrySegment?: string;
}

export interface OminitySiteSupportOptions {
  readonly getConfig: () => OminitySiteSupportConfig;
  readonly routeResolvers?: Readonly<Record<string, CmsRouteLinkResolver>>;
  /** @deprecated CMS page requests now use only the supported `filter[slug]` query parameter. */
  readonly stripCmsPagesPathQuery?: boolean;
  readonly cmsNormalizers?: Partial<CmsResponseNormalizers>;
}

export interface OminitySiteSupport {
  readonly cmsRouting: CmsRoutingConfig;
  readonly cmsLinkResolver: CmsLinkResolver;
  readonly cmsLocalizedStringLinkResolver: CmsLinkResolver;
  getDevToolHttpClient(source: OminityDebugSource): HTTPClient | undefined;
  getDebugHttpClient(source: OminityDebugSource): HTTPClient | undefined;
  getCmsClient(): CmsClient;
  getCmsPageByPath(input: CmsGetPageByPathInput): Promise<CmsPage | null>;
  getCmsRoutes(input?: CmsGetRoutesInput): Promise<ReadonlyArray<CmsRoute>>;
  /** Resolves a path to its route (`cms/routes/resolve`); null when nothing lives there. */
  resolveCmsRoute(input: CmsResolveRouteInput): Promise<CmsRoute | null>;
  getCmsMenus(input?: CmsGetMenusInput): Promise<ReadonlyArray<CmsMenu>>;
  getMainMenu(locale?: string): Promise<CmsMenu | null>;
  getCurrentChannel(): Promise<CmsChannel | null>;
  getChannelContext(): Promise<OminityChannelContext>;
  getDevToolChannelInfo(): Promise<OminityDebugChannelInfo | undefined>;
  getSupportedLocales(): Promise<ReadonlyArray<CmsLocale>>;
  getChannelAwareCmsRouting(): Promise<CmsRoutingConfig>;
  resolveRequestLocale(request: Request): Promise<string | undefined>;
  resolveRequestSdkLanguage(request: Request): Promise<string | undefined>;
  resolveRequestCountry(request: Request): Promise<string | undefined>;
  variantMatchesCurrentStrategy(variant: OminityLocaleVariant): boolean;
  resolveLocaleForVariant(input: ResolveLocaleForVariantInput): Promise<string | null>;
  generateLocaleStaticParamsForVariant(
    variant: OminityLocaleVariant,
  ): Promise<ReadonlyArray<Readonly<Record<string, string>>>>;
  resetCaches(): void;
}

function chooseDefaultLocale(
  locales: ReadonlyArray<CmsLocale>,
  channelContext: {
    readonly defaultCountry?: string | undefined;
    readonly defaultLanguageCode?: string | undefined;
  },
  fallbackLocale: string,
): string {
  const candidates: string[] = [];
  const defaultLanguage = channelContext.defaultLanguageCode;
  const defaultCountry = channelContext.defaultCountry;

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

  const explicitDefault = locales.find((locale) => locale.default === true)?.code;
  if (explicitDefault) {
    candidates.push(normalizeLocaleCode(explicitDefault));
  }

  candidates.push(normalizeLocaleCode(fallbackLocale));
  candidates.push(normalizeLocaleCode(locales[0]?.code ?? fallbackLocale));

  const available = new Set(locales.map((locale) => normalizeLocaleCode(locale.code)));
  return candidates.find((candidate) => available.has(candidate))
    ?? normalizeLocaleCode(locales[0]?.code ?? fallbackLocale);
}

function buildChannelContext(
  input: {
    readonly config: OminitySiteSupportConfig;
    readonly locales: ReadonlyArray<CmsLocale>;
    readonly channel?: {
      readonly id?: string | undefined;
      readonly identifier?: string | undefined;
      readonly defaultLanguageCode?: string | undefined;
      readonly defaultCountryCode?: string | undefined;
      readonly defaultCurrencyCode?: string | undefined;
      readonly countries?: ReadonlyArray<{
        readonly code: string;
        readonly currency?: string | undefined;
        readonly enabled?: boolean | undefined;
      }>;
      readonly currencies?: ReadonlyArray<{ readonly code: string }>;
    };
  },
): OminityChannelContext {
  const configuredLocales = input.config.locales ?? [];
  const fallbackLocale = input.config.defaultLocale
    ?? configuredLocales.find((locale) => locale.default === true)?.code
    ?? configuredLocales[0]?.code
    ?? "en";
  const normalizedLocales = normalizeConfiguredLocales(input.locales, fallbackLocale);
  const defaultLocale = chooseDefaultLocale(
    normalizedLocales,
    {
      defaultLanguageCode: input.channel?.defaultLanguageCode,
      defaultCountry: input.channel?.defaultCountryCode,
    },
    fallbackLocale,
  );

  const locales = normalizedLocales.map((locale) => ({
    ...locale,
    ...(normalizeLocaleCode(locale.code) === defaultLocale ? { default: true } : {}),
  }));
  const languages = uniqueOrdered(
    locales
      .map((locale) => parseLocaleCode(normalizeLocaleCode(locale.code)).language || locale.language)
      .filter((language) => language.length > 0),
  );
  const localeCountries = locales
    .map((locale) => locale.country)
    .filter((country): country is string => typeof country === "string")
    .map((country) => country.toUpperCase());
  const activeChannelCountries = (input.channel?.countries ?? [])
    .filter((country) => country.enabled !== false);
  const channelCountries = activeChannelCountries.map((country) => country.code.toUpperCase());
  const countries = input.channel
    ? uniqueOrdered(channelCountries)
    : uniqueOrdered(localeCountries);
  const countryCurrencyMap = Object.fromEntries(
    activeChannelCountries
      .flatMap((country) => {
        if (typeof country.currency !== "string" || country.currency.length === 0) {
          return [];
        }

        return [[country.code.toUpperCase(), country.currency.toUpperCase()] as const];
      }),
  );
  const currencies = uniqueOrdered(
    (input.channel?.currencies ?? [])
      .map((currency) => currency.code.toUpperCase())
      .filter((currency) => currency.length > 0),
  );
  const requestedDefaultCountry = input.channel?.defaultCountryCode?.toUpperCase()
    ?? parseLocaleCode(defaultLocale).country;
  const defaultCountry = requestedDefaultCountry && countries.includes(requestedDefaultCountry)
    ? requestedDefaultCountry
    : countries[0];
  const defaultCurrency = input.channel?.defaultCurrencyCode?.toUpperCase()
    ?? (typeof defaultCountry === "string" ? countryCurrencyMap[defaultCountry.toUpperCase()] : undefined)
    ?? currencies[0];

  return {
    ...(typeof input.channel?.id === "string" ? { id: input.channel.id } : {}),
    ...(typeof input.channel?.identifier === "string" ? { identifier: input.channel.identifier } : {}),
    defaultLocale,
    ...(typeof defaultCountry === "string" ? { defaultCountry: defaultCountry.toUpperCase() } : {}),
    ...(typeof defaultCurrency === "string" ? { defaultCurrency: defaultCurrency.toUpperCase() } : {}),
    locales,
    languages,
    countries,
    countryCurrencyMap,
    currencies,
  };
}

function localesForChannel(
  channel: CmsChannel | null,
  availableLocales: ReadonlyArray<CmsLocale>,
): ReadonlyArray<CmsLocale> {
  const activeLanguages = channel?.languages.filter((language) => language.active !== false) ?? [];
  if (activeLanguages.length === 0) {
    return availableLocales;
  }

  const result = activeLanguages.map((language) => {
    const requestedCode = normalizeLocaleCode(language.localeCode ?? language.code);
    const requestedLanguage = parseLocaleCode(requestedCode).language;
    const matchingLocale = availableLocales.find((locale) => {
      return normalizeLocaleCode(locale.code) === requestedCode;
    });
    const code = requestedCode;
    const parsed = parseLocaleCode(code);
    const country = language.localeTerritory ?? matchingLocale?.country ?? parsed.country;

    return {
      ...(matchingLocale ?? {}),
      code,
      language: parsed.language || requestedLanguage,
      ...(country ? { country: country.toUpperCase() } : {}),
      label: language.name,
      ...(language.default === true ? { default: true } : {}),
    } satisfies CmsLocale;
  });

  return Array.from(new Map(result.map((locale) => [locale.code, locale])).values());
}

function cookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (typeof cookieHeader !== "string" || cookieHeader.length === 0) {
    return undefined;
  }

  const entries = cookieHeader.split(";");
  for (const entry of entries) {
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex < 0) {
      continue;
    }

    const key = entry.slice(0, separatorIndex).trim();
    if (key !== name) {
      continue;
    }

    const raw = entry.slice(separatorIndex + 1).trim();
    if (!raw) {
      return undefined;
    }

    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  return undefined;
}

function localeCandidate(value: string | null | undefined): string | undefined {
  const raw = asNonEmpty(value);
  if (!raw) {
    return undefined;
  }

  const token = raw.split(",")[0]?.split(";")[0]?.trim();
  if (!token) {
    return undefined;
  }

  return normalizeLocaleCode(token.replaceAll("_", "-"));
}

function countryCandidate(value: string | null | undefined): string | undefined {
  const raw = asNonEmpty(value);
  if (!raw) {
    return undefined;
  }

  const token = raw.split(",")[0]?.split(";")[0]?.trim();
  if (!token) {
    return undefined;
  }

  const uppercase = token.toUpperCase().replaceAll("_", "-");
  if (!/^[A-Z]{2}$/.test(uppercase)) {
    return undefined;
  }

  if (uppercase === "XX" || uppercase === "T1") {
    return undefined;
  }

  return uppercase;
}

function countryFromLocale(locale: string | undefined): string | undefined {
  if (typeof locale !== "string" || locale.length === 0) {
    return undefined;
  }

  const country = parseLocaleCode(normalizeLocaleCode(locale)).country;
  return typeof country === "string" && country.length > 0 ? country.toUpperCase() : undefined;
}

function pathnameFromUrlLike(value: string | null | undefined): string | undefined {
  const trimmed = asNonEmpty(value);
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith("/")) {
    return trimmed;
  }

  try {
    return new URL(trimmed).pathname;
  } catch {
    return undefined;
  }
}

function explicitCountryFromRequestHeaders(request: Request): string | undefined {
  const candidates = [
    request.headers.get("x-ominity-country"),
    request.headers.get("x-country"),
    request.headers.get("x-country-code"),
  ];

  for (const candidate of candidates) {
    const normalized = countryCandidate(candidate);
    if (normalized) {
      return normalized;
    }
  }

  return undefined;
}

function detectedCountryFromRequestHeaders(request: Request): string | undefined {
  const candidates = [
    request.headers.get("x-vercel-ip-country"),
    request.headers.get("cf-ipcountry"),
    request.headers.get("cloudfront-viewer-country"),
    request.headers.get("fastly-country-code"),
    request.headers.get("x-appengine-country"),
  ];

  for (const candidate of candidates) {
    const normalized = countryCandidate(candidate);
    if (normalized) {
      return normalized;
    }
  }

  return undefined;
}

export function createOminitySiteSupport(
  options: OminitySiteSupportOptions,
): OminitySiteSupport {
  let cachedLiveClient: CmsClient | null = null;
  let cachedCurrentChannelPromise: Promise<CmsChannel | null> | null = null;
  let cachedChannelContextPromise: Promise<OminityChannelContext> | null = null;
  let cachedChannelAwareRoutingPromise: Promise<CmsRoutingConfig> | null = null;

  const baseConfig = options.getConfig();
  const baseLocales = baseConfig.locales ?? [];
  const baseDefaultLocale = baseConfig.defaultLocale
    ?? baseLocales.find((locale) => locale.default === true)?.code
    ?? baseLocales[0]?.code
    ?? "en";
  const cmsRouting = createRoutingConfig({
    defaultLocale: baseDefaultLocale,
    locales: baseLocales,
    localeSegmentStrategy: baseConfig.localeSegmentStrategy,
    canonicalRedirectPolicy: baseConfig.canonicalRedirectPolicy,
    trailingSlash: baseConfig.trailingSlash,
    basePath: baseConfig.basePath,
  });
  const cmsLinkResolver = createCmsLinkResolver({
    config: cmsRouting,
    ...(options.routeResolvers ? { routeResolvers: options.routeResolvers } : {}),
    stringLinkStrategy: baseConfig.stringLinkStrategy,
  });
  const cmsLocalizedStringLinkResolver = createCmsLinkResolver({
    config: cmsRouting,
    ...(options.routeResolvers ? { routeResolvers: options.routeResolvers } : {}),
    stringLinkStrategy: "localize-relative",
  });

  const getDebugHttpClient = (source: OminityDebugSource): HTTPClient | undefined => {
    const config = options.getConfig();
    const enabled = config.devTool ?? config.debugBar;
    return getCachedOminityDebugHttpClient({
      source,
      ...(typeof enabled === "boolean" ? { enabled } : {}),
    });
  };
  const getDevToolHttpClient = getDebugHttpClient;

  const getCmsClient = (): CmsClient => {
    if (cachedLiveClient) {
      return cachedLiveClient;
    }

    const config = options.getConfig();
    const env = readOminityConfig({
      ...(config.url ? { url: config.url } : {}),
      ...(config.publishableKey ? { publishableKey: config.publishableKey } : {}),
      ...(config.secretKey ? { secretKey: config.secretKey } : {}),
    });
    const devToolEnabled = config.devTool ?? config.debugBar;
    const debugFetcher = getCachedOminityDebugFetcher({
      source: "cms",
      ...(typeof devToolEnabled === "boolean" ? { enabled: devToolEnabled } : {}),
    });

    cachedLiveClient = createCmsClient({
      config: {
        url: env.url,
        publishableKey: env.publishableKey,
        ...(env.secretKey ? { secretKey: env.secretKey } : {}),
      },
      fetcher: debugFetcher ?? defaultFetcher,
      ...(options.cmsNormalizers ? { normalizers: options.cmsNormalizers } : {}),
      ...(typeof config.debugLogs === "boolean"
        ? {
            debug: {
              enabled: config.debugLogs,
            },
          }
        : {}),
    });

    return cachedLiveClient;
  };

  const getCmsPageByPath = async (
    input: CmsGetPageByPathInput,
  ): Promise<CmsPage | null> => {
    const locale = typeof input.locale === "string" ? toSdkLanguage(input.locale) : undefined;

    try {
      return await getCmsClient().getPageByPath({
        ...input,
        ...(typeof locale === "string" ? { locale } : {}),
      });
    } catch {
      return null;
    }
  };

  const resolveCmsRoute = async (input: CmsResolveRouteInput): Promise<CmsRoute | null> => {
    const locale = typeof input.locale === "string" ? toSdkLanguage(input.locale) : undefined;
    try {
      return await getCmsClient().resolveRoute({ ...input, ...(typeof locale === "string" ? { locale } : {}) });
    } catch {
      return null;
    }
  };

  const getCmsRoutes = async (
    input?: CmsGetRoutesInput,
  ): Promise<ReadonlyArray<CmsRoute>> => {
    const locale = typeof input?.locale === "string" ? toSdkLanguage(input.locale) : undefined;

    try {
      return await getCmsClient().getRoutes({
        ...input,
        ...(typeof locale === "string" ? { locale } : {}),
      });
    } catch {
      return [];
    }
  };

  const getCmsMenus = async (
    input?: CmsGetMenusInput,
  ): Promise<ReadonlyArray<CmsMenu>> => {
    const locale = typeof input?.locale === "string" ? toSdkLanguage(input.locale) : undefined;

    try {
      return await getCmsClient().getMenus({
        ...input,
        ...(typeof locale === "string" ? { locale } : {}),
      });
    } catch {
      return [];
    }
  };

  const getMainMenu = async (locale?: string): Promise<CmsMenu | null> => {
    const menus = await getCmsMenus({
      key: "main",
      ...(locale ? { locale } : {}),
    });

    return menus[0] ?? null;
  };

  const getCurrentChannel = async (): Promise<CmsChannel | null> => {
    if (cachedCurrentChannelPromise) {
      return cachedCurrentChannelPromise;
    }

    cachedCurrentChannelPromise = Promise.resolve()
      .then(() => getCmsClient().getChannel())
      .catch(() => null);
    return cachedCurrentChannelPromise;
  };

  const getChannelContext = async (): Promise<OminityChannelContext> => {
    if (cachedChannelContextPromise) {
      return cachedChannelContextPromise;
    }

    cachedChannelContextPromise = (async () => {
      const config = options.getConfig();
      const configuredLocales = config.locales ?? [];
      const fallback = buildChannelContext({
        config,
        locales: configuredLocales,
      });

      try {
        const channelResource = await getCurrentChannel();
        const locales = localesForChannel(channelResource, configuredLocales);
        const channel = channelResource
          ? {
              id: channelResource.id,
              ...(typeof channelResource.identifier === "string"
                ? { identifier: channelResource.identifier }
                : {}),
              ...(typeof channelResource.defaultLanguageCode === "string"
                ? { defaultLanguageCode: channelResource.defaultLanguageCode }
                : {}),
              ...(typeof channelResource.defaultCountryCode === "string"
                ? { defaultCountryCode: channelResource.defaultCountryCode }
                : {}),
              ...(typeof channelResource.defaultCurrencyCode === "string"
                ? { defaultCurrencyCode: channelResource.defaultCurrencyCode }
                : {}),
              ...(channelResource.countries.length > 0 ? { countries: channelResource.countries } : {}),
              ...(channelResource.currencies.length > 0 ? { currencies: channelResource.currencies } : {}),
            }
          : undefined;

        return buildChannelContext({
          config,
          locales,
          ...(channel ? { channel } : {}),
        });
      } catch {
        return fallback;
      }
    })();

    return cachedChannelContextPromise;
  };

  const getDevToolChannelInfo = async (): Promise<OminityDebugChannelInfo | undefined> => {
    const [channel, context] = await Promise.all([
      getCurrentChannel(),
      getChannelContext(),
    ]);
    if (!channel) {
      return undefined;
    }

    const config = options.getConfig();
    return createOminityDevToolChannelInfo({
      channel,
      defaultLocale: context.defaultLocale,
      locales: context.locales,
      languages: context.languages,
      countries: context.countries,
      currencies: context.currencies,
      countryCurrencyMap: context.countryCurrencyMap,
      source: "detected",
    });
  };

  const getChannelAwareCmsRouting = async (): Promise<CmsRoutingConfig> => {
    if (cachedChannelAwareRoutingPromise) {
      return cachedChannelAwareRoutingPromise;
    }

    cachedChannelAwareRoutingPromise = (async () => {
      const config = options.getConfig();
      const channel = await getChannelContext();

      return createRoutingConfig({
        defaultLocale: channel.defaultLocale,
        locales: channel.locales,
        localeSegmentStrategy: config.localeSegmentStrategy,
        canonicalRedirectPolicy: config.canonicalRedirectPolicy,
        trailingSlash: config.trailingSlash,
        basePath: config.basePath,
      });
    })();

    return cachedChannelAwareRoutingPromise;
  };

  const getSupportedLocales = async (): Promise<ReadonlyArray<CmsLocale>> => {
    return (await getChannelContext()).locales;
  };

  const localeFromPath = (pathname: string, routing: CmsRoutingConfig): string | undefined => {
    if (routing.localeSegmentStrategy === "none") {
      return undefined;
    }

    const relativePath = removeBasePath(pathname, routing.basePath);
    const segments = splitPath(relativePath);
    const matched = matchLocaleFromSegments(segments, routing);
    if (!matched || matched.consumedSegments <= 0) {
      return undefined;
    }

    return normalizeLocaleCode(matched.locale);
  };

  const resolveRequestLocale = async (request: Request): Promise<string | undefined> => {
    const config = options.getConfig();
    const localeCookieName = config.homeLocaleRedirectCookieName ?? DEFAULT_LOCALE_COOKIE_NAME;

    const fromLocaleHeader = localeCandidate(request.headers.get("x-ominity-locale"));
    if (fromLocaleHeader) {
      return fromLocaleHeader;
    }

    const fromLanguageHeader = localeCandidate(request.headers.get("x-ominity-language"));
    if (fromLanguageHeader) {
      return fromLanguageHeader;
    }

    const fromLocaleCookie = localeCandidate(cookieValue(request.headers.get("cookie"), localeCookieName));
    if (fromLocaleCookie) {
      return fromLocaleCookie;
    }

    const routing = await getChannelAwareCmsRouting();
    const refererPath = pathnameFromUrlLike(request.headers.get("referer"));
    if (refererPath) {
      const fromReferer = localeFromPath(refererPath, routing);
      if (fromReferer) {
        return fromReferer;
      }
    }

    const requestPath = pathnameFromUrlLike(request.url);
    if (requestPath) {
      const fromRequestPath = localeFromPath(requestPath, routing);
      if (fromRequestPath) {
        return fromRequestPath;
      }
    }

    return localeCandidate(request.headers.get("accept-language"));
  };

  const resolveRequestSdkLanguage = async (request: Request): Promise<string | undefined> => {
    const locale = await resolveRequestLocale(request);
    return toSdkLanguage(locale);
  };

  const resolveRequestCountry = async (request: Request): Promise<string | undefined> => {
    const channelContext = await getChannelContext();
    const allowedCountries = new Set(channelContext.countries.map((country) => country.toUpperCase()));
    const isAllowedCountry = (country: string): boolean => {
      if (allowedCountries.size === 0) {
        return true;
      }

      return allowedCountries.has(country.toUpperCase());
    };
    const tryCountry = (value: string | undefined): string | undefined => {
      if (!value) {
        return undefined;
      }

      const normalized = value.toUpperCase();
      return isAllowedCountry(normalized) ? normalized : undefined;
    };

    const fromExplicitHeader = tryCountry(explicitCountryFromRequestHeaders(request));
    if (fromExplicitHeader) {
      return fromExplicitHeader;
    }

    const fromCountryCookie = tryCountry(
      cookieValue(request.headers.get("cookie"), DEFAULT_COUNTRY_COOKIE_NAME),
    );
    if (fromCountryCookie) {
      return fromCountryCookie;
    }

    const routing = await getChannelAwareCmsRouting();
    if (routing.localeSegmentStrategy === "country-language") {
      const locale = await resolveRequestLocale(request);
      const fromLocale = tryCountry(countryFromLocale(locale));
      if (fromLocale) {
        return fromLocale;
      }
    }

    const fromDetectedHeaders = tryCountry(detectedCountryFromRequestHeaders(request));
    if (fromDetectedHeaders) {
      return fromDetectedHeaders;
    }

    const fromAcceptLanguage = tryCountry(
      countryFromLocale(localeCandidate(request.headers.get("accept-language"))),
    );
    if (fromAcceptLanguage) {
      return fromAcceptLanguage;
    }

    const fromDefaultCountry = tryCountry(channelContext.defaultCountry);
    if (fromDefaultCountry) {
      return fromDefaultCountry;
    }

    const fromDefaultLocale = tryCountry(countryFromLocale(channelContext.defaultLocale));
    if (fromDefaultLocale) {
      return fromDefaultLocale;
    }

    return channelContext.countries[0]?.toUpperCase();
  };

  const variantMatchesCurrentStrategy = (variant: OminityLocaleVariant): boolean => {
    return options.getConfig().localeSegmentStrategy === variant;
  };

  const resolveLocaleForVariant = async (
    input: ResolveLocaleForVariantInput,
  ): Promise<string | null> => {
    const config = options.getConfig();
    if (config.localeSegmentStrategy !== input.variant) {
      return null;
    }

    const routing = await getChannelAwareCmsRouting();
    if (input.variant === "none") {
      return normalizeLocaleCode(routing.defaultLocale);
    }

    if (input.variant === "language") {
      if (!input.localeSegment) {
        return null;
      }

      const matched = matchLocaleFromSegments([input.localeSegment], routing);
      if (!matched || matched.consumedSegments !== 1) {
        return null;
      }

      return normalizeLocaleCode(matched.locale);
    }

    if (!input.countrySegment || !input.localeSegment) {
      return null;
    }

    const matched = matchLocaleFromSegments([input.countrySegment, input.localeSegment], routing);
    if (!matched || matched.consumedSegments !== 2) {
      return null;
    }

    return normalizeLocaleCode(matched.locale);
  };

  const generateLocaleStaticParamsForVariant = async (
    variant: OminityLocaleVariant,
  ): Promise<ReadonlyArray<Readonly<Record<string, string>>>> => {
    const config = options.getConfig();
    if (config.localeSegmentStrategy !== variant) {
      return [];
    }

    if (variant === "none") {
      return [{}];
    }

    const channelContext = await getChannelContext();
    const result: Array<Readonly<Record<string, string>>> = [];

    for (const locale of channelContext.locales) {
      const parsed = parseLocaleCode(normalizeLocaleCode(locale.code));
      const language = parsed.language || locale.language;

      if (variant === "language") {
        if (language.length > 0) {
          result.push({ locale: language });
        }

        continue;
      }

      const country = parsed.country ?? locale.country;
      if (!country || language.length === 0) {
        continue;
      }

      result.push({
        country: country.toLowerCase(),
        locale: language,
      });
    }

    const deduped = new Map<string, Readonly<Record<string, string>>>();
    for (const entry of result) {
      deduped.set(JSON.stringify(entry), entry);
    }

    return Array.from(deduped.values());
  };

  const resetCaches = (): void => {
    cachedLiveClient = null;
    cachedCurrentChannelPromise = null;
    cachedChannelContextPromise = null;
    cachedChannelAwareRoutingPromise = null;
  };

  return {
    cmsRouting,
    cmsLinkResolver,
    cmsLocalizedStringLinkResolver,
    getDevToolHttpClient,
    getDebugHttpClient,
    getCmsClient,
    resolveCmsRoute,
    getCmsPageByPath,
    getCmsRoutes,
    getCmsMenus,
    getMainMenu,
    getCurrentChannel,
    getChannelContext,
    getDevToolChannelInfo,
    getSupportedLocales,
    getChannelAwareCmsRouting,
    resolveRequestLocale,
    resolveRequestSdkLanguage,
    resolveRequestCountry,
    variantMatchesCurrentStrategy,
    resolveLocaleForVariant,
    generateLocaleStaticParamsForVariant,
    resetCaches,
  };
}
