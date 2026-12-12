import type { ChannelClient, Fetcher } from "@ominity/api-typescript/channel";
import type { CmsRoutingConfig } from "./routing/config.js";

export type CmsPrimitive = string | number | boolean | null;

export type CmsFieldObject = {
  readonly [key: string]: CmsFieldValue;
};

export type CmsFieldArray = ReadonlyArray<CmsFieldValue>;

export type CmsFieldValue = CmsPrimitive | CmsFieldObject | CmsFieldArray | CmsPageComponent;

export interface CmsPageComponent {
  readonly id: string;
  readonly key: string;
  readonly type: string;
  readonly fields: Readonly<Record<string, CmsFieldValue>>;
  readonly children: ReadonlyArray<CmsPageComponent>;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface CmsPageTranslation {
  readonly locale: string;
  readonly path: string;
  readonly slug: string;
  readonly canonical?: boolean;
}

export interface CmsSeoRobots {
  readonly index?: boolean;
  readonly follow?: boolean;
  readonly noarchive?: boolean;
  readonly nosnippet?: boolean;
  readonly noimageindex?: boolean;
}

export interface CmsSeoOpenGraphImage {
  readonly url: string;
  readonly alt?: string;
}

export interface CmsSeo {
  readonly title?: string;
  readonly description?: string;
  readonly canonicalUrl?: string;
  readonly robots?: CmsSeoRobots;
  readonly openGraph?: {
    readonly title?: string;
    readonly description?: string;
    readonly type?: string;
    readonly images?: ReadonlyArray<CmsSeoOpenGraphImage>;
  };
}

export interface CmsPage {
  readonly id: string;
  readonly locale: string;
  readonly path: string;
  readonly slug: string;
  readonly canonicalPath: string;
  readonly title?: string;
  readonly description?: string;
  readonly status: "published" | "draft" | "unknown";
  readonly components: ReadonlyArray<CmsPageComponent>;
  readonly translations: ReadonlyArray<CmsPageTranslation>;
  readonly seo?: CmsSeo;
}

export interface CmsMenuItem {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly locale?: string;
  readonly target?: string;
  readonly children: ReadonlyArray<CmsMenuItem>;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface CmsMenu {
  readonly id: string;
  readonly key: string;
  readonly locale: string;
  readonly items: ReadonlyArray<CmsMenuItem>;
}

export interface CmsRoute {
  readonly id: string;
  readonly pageId: string;
  readonly locale: string;
  readonly path: string;
  readonly slug: string;
  readonly canonicalPath: string;
  readonly translations: Readonly<Record<string, string>>;
  readonly redirectsToCanonical?: boolean;
}

export interface CmsLocale {
  readonly code: string;
  readonly language: string;
  readonly country?: string;
  readonly label?: string;
  readonly default?: boolean;
}

export interface CmsChannelLanguage {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly direction?: string;
  readonly localeCode?: string;
  readonly localeTerritory?: string;
  readonly active?: boolean;
  readonly default?: boolean;
}

export interface CmsChannelCountry {
  readonly code: string;
  readonly name: string;
  readonly language?: string;
  readonly currency?: string;
  readonly enabled?: boolean;
  readonly default?: boolean;
}

export interface CmsChannelCurrency {
  readonly code: string;
  readonly name?: string;
  readonly symbol?: string;
  readonly default?: boolean;
}

export interface CmsChannel {
  readonly id: string;
  readonly identifier: string;
  readonly name: string;
  readonly active?: boolean;
  readonly maintenance?: boolean;
  readonly defaultLanguageCode?: string;
  readonly defaultCountryCode?: string;
  readonly defaultCurrencyCode?: string;
  readonly languages: ReadonlyArray<CmsChannelLanguage>;
  readonly countries: ReadonlyArray<CmsChannelCountry>;
  readonly currencies: ReadonlyArray<CmsChannelCurrency>;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface CmsRenderContext {
  readonly page: CmsPage;
  readonly locale: string;
  readonly path: string;
  readonly preview: boolean;
  readonly requestId?: string;
  readonly debug: boolean;
}

export interface CmsMetadataInput {
  readonly page: CmsPage;
  readonly locale?: string;
  readonly baseUrl?: string | URL;
  readonly includeAlternates?: boolean;
  readonly includeCanonical?: boolean;
  readonly fallbackRobots?: CmsSeoRobots;
  readonly localeToHrefLang?: (locale: string) => string;
  readonly routing?: CmsRoutingConfig;
  readonly alternateLanguages?: ReadonlyArray<string>;
  readonly alternateCountries?: ReadonlyArray<string>;
}

export interface CmsClientRequestContext {
  readonly locale?: string;
  /**
   * A storefront preview token (`prv_…`, sent as `Ominity-Preview`) shows drafts; `getOminityPreviewToken()` reads it
   * in a server component. `true`/`false` are accepted for older callers and ignored.
   */
  readonly preview?: string | boolean;
  readonly requestId?: string;
}

export interface CmsClientDebugOptions {
  readonly enabled?: boolean;
  readonly logger?: CmsClientLogger;
  readonly namespace?: string;
}

export type CmsClientLogLevel = "debug" | "info" | "warn" | "error";

export interface CmsClientLogEvent {
  readonly scope: string;
  readonly message: string;
  readonly level: CmsClientLogLevel;
  readonly payload?: unknown;
}

export interface CmsClientLogger {
  log(event: CmsClientLogEvent): void;
}

export interface CmsResponseNormalizers {
  readonly page: (input: unknown) => CmsPage;
  readonly routes: (input: unknown) => ReadonlyArray<CmsRoute>;
  readonly menus: (input: unknown) => ReadonlyArray<CmsMenu>;
  readonly locales: (input: unknown) => ReadonlyArray<CmsLocale>;
  readonly channel: (input: unknown) => CmsChannel;
}

export interface CmsClientOptions {
  /** A ready Channel API client (publishable key on the browser, secret or publishable key on the server). */
  readonly client?: ChannelClient;
  /** Or the settings to create one: the installation URL and a channel key. */
  readonly config?: {
    readonly url: string;
    readonly publishableKey: string;
    readonly secretKey?: string | undefined;
  };
  /** The language when a call names none. */
  readonly language?: string;
  readonly fetcher?: Fetcher;
  readonly normalizers?: Partial<CmsResponseNormalizers>;
  readonly debug?: CmsClientDebugOptions;
}

export interface CmsGetPageByPathInput extends CmsClientRequestContext {
  readonly path: string;
  readonly include?: string;
}

export interface CmsGetRoutesInput extends CmsClientRequestContext {
  readonly include?: string;
}

export interface CmsGetMenusInput extends CmsClientRequestContext {
  readonly key?: string;
  readonly include?: string;
}

export interface CmsGetLocalesInput extends CmsClientRequestContext {
  readonly include?: string;
}

export interface CmsGetChannelInput extends CmsClientRequestContext {
  readonly include?: string;
}

export interface CmsResolveRouteInput extends CmsClientRequestContext {
  readonly path: string;
}

export interface CmsClient {
  /** The Channel API client behind the CMS calls. */
  readonly client: ChannelClient;
  readonly sdkLanguage?: string;
  /** Resolves a path to its route (`GET cms/routes/resolve?path=`); null when nothing lives there. */
  resolveRoute(input: CmsResolveRouteInput): Promise<CmsRoute | null>;
  getPageByPath(input: CmsGetPageByPathInput): Promise<CmsPage | null>;
  getRoutes(input?: CmsGetRoutesInput): Promise<ReadonlyArray<CmsRoute>>;
  getMenus(input?: CmsGetMenusInput): Promise<ReadonlyArray<CmsMenu>>;
  getLocales(input?: CmsGetLocalesInput): Promise<ReadonlyArray<CmsLocale>>;
  getChannel(input?: CmsGetChannelInput): Promise<CmsChannel | null>;
}
