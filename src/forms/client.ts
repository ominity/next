import { ChannelClient, OminityApiError } from "@ominity/api-typescript/channel";
import { formsModule, type Forms } from "@ominity/api-module-forms";

import { createFormsDebugLogger, type FormsClientDebugOptions } from "./debug.js";
import { FormsClientError } from "./errors.js";
import { defaultFormsNormalizers } from "./normalize.js";
import type { FileFieldValue, OminityForm, SubmissionPayload } from "./types.js";
import { resolveApiLanguage } from "../cms/market.js";

export interface FormsGetFormByIdInput {
  readonly formId: number;
  readonly include?: string;
  readonly locale?: string;
  /** A storefront preview token (`prv_…`). */
  readonly preview?: string | boolean;
  readonly requestId?: string;
}

export interface FormsSubmitInput {
  readonly payload: SubmissionPayload;
  readonly requestId?: string;
}

export interface FormsUploadInput {
  readonly formId: number;
  /** The file field's name. */
  readonly field: string;
  readonly file: Blob & { readonly name?: string };
  readonly filename?: string;
}

export interface FormsResponseNormalizers {
  readonly form: (input: unknown) => OminityForm;
  readonly forms: (input: unknown) => ReadonlyArray<OminityForm>;
}

export interface FormsClientAdapter {
  getFormById?(input: FormsGetFormByIdInput): Promise<unknown>;
  submit?(input: FormsSubmitInput): Promise<unknown>;
}

export interface FormsClientOptions {
  /** A Channel API client; the forms module is added when it is missing. */
  readonly client?: ChannelClient;
  /** Or the settings to create one: the installation URL and the publishable key. */
  readonly config?: { readonly url: string; readonly publishableKey: string };
  readonly debug?: FormsClientDebugOptions;
  readonly adapter?: FormsClientAdapter;
  readonly normalizers?: Partial<FormsResponseNormalizers>;
}

export interface FormsClient {
  getFormById(input: FormsGetFormByIdInput): Promise<OminityForm | null>;
  /** `POST extensions/forms/{form}/submissions`: the answer, or a `FormsClientError` (with the API's field messages). */
  submit(input: FormsSubmitInput): Promise<unknown>;
  /** Uploads a file for a file field (`POST extensions/forms/{form}/uploads`, then the presigned upload). */
  upload(input: FormsUploadInput): Promise<FileFieldValue>;
}

/** The forms module of a client, registering it when needed. */
export function formsOf(client: ChannelClient): Forms {
  const modules = client.modules as { forms?: Forms };
  return modules.forms ?? (client.use(formsModule()).modules as { forms: Forms }).forms;
}

function mergeNormalizers(input: Partial<FormsResponseNormalizers> | undefined): FormsResponseNormalizers {
  return {
    form: input?.form ?? defaultFormsNormalizers.form,
    forms: input?.forms ?? defaultFormsNormalizers.forms,
  };
}

/**
 * Uploads a file through the Channel API's presigned upload of a form's file field: `POST extensions/forms/{form}/uploads`, then
 * the signed `PUT`. The answer is the field's value for the submission (`{ key, filename, mimeType, size }`; `url`
 * is the stored file's address without the signature, for display).
 */
export async function uploadFormFile(client: ChannelClient, input: FormsUploadInput): Promise<FileFieldValue> {
  const filename = input.filename ?? input.file.name ?? "upload";
  const mimeType = input.file.type || "application/octet-stream";
  const upload = await formsOf(client).createUpload(input.formId, {
    field: input.field,
    filename,
    mimeType,
    size: input.file.size,
  });
  const response = await fetch(upload.url, {
    method: upload.method,
    headers: { "Content-Type": upload.mimeType, ...upload.headers },
    body: input.file,
  });
  if (!response.ok) {
    throw new FormsClientError("The file could not be uploaded.", { details: { status: response.status, field: input.field } });
  }
  return {
    key: upload.key,
    url: upload.url.split("?")[0] ?? upload.url,
    filename: upload.filename,
    mimeType: upload.mimeType,
    size: upload.size,
  };
}

/**
 * CMS forms on the Channel API: read a form with its fields, submit it (captcha checked by Ominity) and upload files.
 * Works with the publishable key, in the browser and on the server.
 */
export function createFormsClient(options: FormsClientOptions = {}): FormsClient {
  let created: ChannelClient | undefined = options.client;
  const channel = (): ChannelClient => {
    if (created) return created;
    if (!options.config) {
      throw new FormsClientError("createFormsClient needs `client` or `config` ({ url, publishableKey }).");
    }
    return (created = new ChannelClient({ baseUrl: options.config.url, key: options.config.publishableKey, modules: [formsModule()] }));
  };
  const normalizers = mergeNormalizers(options.normalizers);
  const debug = createFormsDebugLogger(options.debug, "forms-client");

  return {
    async getFormById(input) {
      if (input.formId <= 0 || !Number.isInteger(input.formId)) {
        throw new FormsClientError("Invalid formId provided.", { code: "FORMS_CLIENT_RESPONSE_INVALID", details: { formId: input.formId } });
      }
      let payload: unknown;
      if (options.adapter?.getFormById) {
        payload = await options.adapter.getFormById(input);
      } else {
        const language = resolveApiLanguage(input.locale);
        const preview = typeof input.preview === "string" ? input.preview : undefined;
        const client = channel();
        const scoped = language || preview ? client.withContext({ ...(language ? { language } : {}), ...(preview ? { preview } : {}) }) : client;
        try {
          payload = await formsOf(scoped).get(input.formId, { include: input.include ?? "fields" }, {
            ...(input.requestId ? { headers: { "X-Request-Id": input.requestId } } : {}),
          });
        } catch (error) {
          if (error instanceof OminityApiError && error.status === 404) return null;
          debug.emit("error", "Forms request failed", { formId: input.formId, error });
          throw new FormsClientError("Forms request failed", { cause: error, details: { formId: input.formId } });
        }
      }
      return payload === null ? null : normalizers.form(payload);
    },

    async submit(input) {
      if (options.adapter?.submit) return options.adapter.submit(input);
      try {
        return await formsOf(channel()).submit(input.payload.formId, {
          data: input.payload.data,
          ...(input.payload.recaptchaToken ? { recaptchaToken: input.payload.recaptchaToken } : {}),
        }, input.requestId ? { headers: { "X-Request-Id": input.requestId } } : undefined);
      } catch (error) {
        throw new FormsClientError(error instanceof OminityApiError ? error.detail || error.title : "The form could not be submitted.", {
          cause: error,
          details: {
            formId: input.payload.formId,
            ...(error instanceof OminityApiError ? { status: error.status, code: error.code, ...(error.fields ? { fields: error.fields } : {}) } : {}),
          },
        });
      }
    },

    upload: (input) => uploadFormFile(channel(), input),
  };
}

export type { FormsClientDebugOptions };
