import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { normalizeOminityForm, normalizeOminityForms } from "../dist/forms/normalize.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function readFixture(name) {
  const fixturePath = path.join(__dirname, "fixtures", name);
  const raw = await readFile(fixturePath, "utf-8");
  return JSON.parse(raw);
}

test("normalizeOminityForm normalizes wrapped form payload", async () => {
  const fixture = await readFixture("form.fixture.json");

  const form = normalizeOminityForm(fixture);

  assert.equal(form.id, 101);
  assert.equal(form.name, "contact");
  assert.equal(form._embedded.formFields.length, 3);
  assert.equal(form._embedded.formFields[0].name, "full_name");
  assert.equal(form._embedded.formFields[0].validation.isRequired, true);
  assert.deepEqual(form._embedded.formFields[1].options, ["page_url", "locale"]);
  assert.equal(form._embedded.formFields[2].type, "recaptcha");
  assert.deepEqual(form._embedded.formFields[2].options, {
    version: "v3",
    siteKey: "public-site-key",
    minimumScore: 0.5,
    expectedAction: "form_submit",
  });
});

test("normalizeOminityForms normalizes list payload", async () => {
  const fixture = await readFixture("form.fixture.json");

  const forms = normalizeOminityForms({
    items: [fixture.data],
  });

  assert.equal(forms.length, 1);
  assert.equal(forms[0].title, "Contact us");
});

test("a consent field keeps its type, starts unticked and submits a boolean", async () => {
  const { getDefaultValue, normalizeSubmissionData } = await import("../dist/forms/utils/fields.js");
  const form = normalizeOminityForm({
    id: 7,
    name: "newsletter",
    _embedded: {
      formFields: [
        { id: 1, formId: 7, type: "email", name: "email", label: "Email" },
        { id: 2, formId: 7, type: "consent", name: "marketing", label: "Send me news", defaultValue: "1", options: { topics: ["news"] } },
      ],
    },
  });
  const consent = form._embedded.formFields[1];

  assert.equal(consent.type, "consent");
  assert.equal(getDefaultValue(consent, {}), false);
  assert.deepEqual(normalizeSubmissionData({ email: "ann@northwind.example", marketing: "on" }, form._embedded.formFields), {
    email: "ann@northwind.example",
    marketing: true,
  });
});
