# Forms

`@ominity/next/forms` renders Ominity forms and submits them straight to the Channel API with the publishable key:

- `FormRenderer`, a client form renderer (react-hook-form) with themes and component overrides (shadcn-friendly)
- `createFormsClient`, to read a form with its fields and submit or upload outside the renderer
- typed normalization of the form payload

It needs `@ominity/api-module-forms` 2.0 and `react-hook-form`.

## What to import

```ts
import {
  FormRenderer,
  createFormsClient,
  createShadcnFormComponents,
  tailwindDefaultTheme,
} from "@ominity/next/forms";
```

## Reading a form

```ts
// server component
import { createFormsClient } from "@ominity/next/forms";

const forms = createFormsClient({
  config: { url: process.env.OMINITY_URL!, publishableKey: process.env.OMINITY_PUBLISHABLE_KEY! },
});
const form = await forms.getFormById({ formId: 101, locale: "nl-BE", preview: previewToken });
```

`GET extensions/forms/{form}?include=fields`; `null` when the form does not exist. Pass `client` instead of `config` to reuse a
`ChannelClient` (the forms module is added when missing).

## Rendering forms in Client Components

```tsx
"use client";

import { FormRenderer } from "@ominity/next/forms";

export function ContactFormClient({ form }: { form: OminityForm }) {
  return (
    <FormRenderer
      form={form}
      styled
      defaultPhoneCountry="BE"
      onSubmitSuccess={() => {
        // toast / state update
      }}
    />
  );
}
```

The page stays SSG/ISR/SSR-compatible; only the form is a client boundary.

When your form payload includes a `recaptcha` field with options, `FormRenderer` can auto-configure the client-side reCAPTCHA integration from that field (`provider`, `siteKey`, `version`, `scriptUrl`, `clientApiNamespace`, `expectedAction`). Score-based `v3` remains hidden, while `v2_checkbox` renders as a normal field with label/helper/error support.

## Submitting

Inside `OminityProvider` the renderer submits with the provider's public client:
`POST extensions/forms/{form}/submissions` with `{ data, recaptchaToken }`. A filled honeypot field stops the submission in the
browser; Ominity checks the captcha, sees the visitor's IP and user agent directly, and answers validation errors per field, which the renderer shows.

- `client`: a `ChannelClient` to submit with, outside `OminityProvider`.
- `submitUrl`: an endpoint of your own instead of the Channel API. It receives
  `{ formId, userId, data, recaptchaToken, honeypotFields }` as JSON and answers `{ error }` on failure.

### File uploads

A file field keeps the chosen file until submit. The renderer then asks for an upload with
`POST extensions/forms/{form}/uploads` (`{ field, filename, mimeType, size }`), `PUT`s the file to the presigned URL it answers
(with its `headers`), and submits the field as `{ key, url, filename, mimeType, size }` (`key` is the upload's storage
key). Outside the renderer:

```ts
const value = await forms.upload({ formId: 101, field: "cv", file });
```

## Adapters

`createFormsClient({ adapter: { getFormById, submit } })` replaces the Channel API calls, for forms kept elsewhere or
in tests. `normalizers` overrides how a form payload is normalized.

## shadcn component integration

You can map shadcn primitives to the form renderer:

```tsx
import {
  createShadcnFormComponents,
  FormRenderer,
  tailwindDefaultTheme,
} from "@ominity/next/forms";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";

const components = createShadcnFormComponents({
  Input,
  Textarea,
  Select,
  Checkbox,
  Button,
});

<FormRenderer
  form={form}
  components={components}
  styled
  themeOverride={tailwindDefaultTheme}
/>;
```

## Themes

Built-in theme exports:

- `unstyledTheme`
- `tailwindDefaultTheme`
- `loungeDepotFormTheme` (migration helper)

Use `themeOverride` + `pt` for project-specific styling.
