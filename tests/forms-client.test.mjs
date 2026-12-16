import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { createFormsClient } from "../dist/forms/client.js";
import { FormsClientError } from "../dist/forms/index.js";
import { API, fakeChannelApi, hal, problem, testConfig } from "./fixtures/channel-api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(await readFile(path.join(__dirname, "fixtures", "form.fixture.json"), "utf-8"));
const config = { url: testConfig.url, publishableKey: testConfig.publishableKey };

test("createFormsClient reads a form with its fields from the Channel API with the publishable key", async (t) => {
  const api = fakeChannelApi({ "GET extensions/forms/101": () => hal(fixture) });
  t.after(api.restore);

  const form = await createFormsClient({ config }).getFormById({ formId: 101, locale: "nl-BE", preview: "prv_abc" });
  assert.equal(form.id, 101);
  const [call] = api.calls;
  assert.ok(call.url.href.startsWith(`${API}/extensions/forms/101`));
  assert.equal(call.url.searchParams.get("include"), "fields");
  assert.equal(call.headers.get("ominity-key"), "pk_test_123");
  assert.equal(call.headers.get("authorization"), null);
  assert.equal(call.headers.get("accept-language"), "nl");
  assert.equal(call.headers.get("ominity-preview"), "prv_abc");
});

test("createFormsClient answers null for a form that does not exist", async (t) => {
  const api = fakeChannelApi({});
  t.after(api.restore);
  assert.equal(await createFormsClient({ config }).getFormById({ formId: 5 }), null);
});

test("submissions go straight to the Channel API; validation errors keep the API's field messages", async (t) => {
  const api = fakeChannelApi({
    "POST extensions/forms/101/submissions": (call) => call.body.data.email
      ? hal({ resource: "form_submission", id: 9 }, 201)
      : problem(422, "validation_failed", "Validation failed", { errors: { email: ["The email field is required."] } }),
  });
  t.after(api.restore);
  const client = createFormsClient({ config });

  const ok = await client.submit({ payload: { formId: 101, data: { email: "a@b.test" }, recaptchaToken: "tok", honeypotFields: [] } });
  assert.equal(ok.id, 9);
  assert.deepEqual(api.calls[0].body, { data: { email: "a@b.test" }, recaptchaToken: "tok" });

  await assert.rejects(
    client.submit({ payload: { formId: 101, data: {}, honeypotFields: [] } }),
    (error) => error instanceof FormsClientError && error.details.status === 422 && error.details.fields.email[0] === "The email field is required.",
  );
});

test("file uploads ask for a presigned upload, put the file there and keep the storage key", async (t) => {
  const api = fakeChannelApi({
    "POST extensions/forms/101/uploads": () => hal({
      key: "forms/tmp/101/01jf3q7r.pdf",
      url: "https://uploads.test/bucket/file?sig=1",
      method: "PUT",
      headers: { "x-amz-acl": "private" },
      expiresAt: "2030-01-01T00:00:00Z",
      field: "cv",
      filename: "cv.pdf",
      mimeType: "application/pdf",
      size: 5,
    }, 201),
    "PUT https://uploads.test/bucket/file?sig=1": () => new Response(null, { status: 200 }),
  });
  t.after(api.restore);

  const file = new File(["hello"], "cv.pdf", { type: "application/pdf" });
  const value = await createFormsClient({ config }).upload({ formId: 101, field: "cv", file });
  assert.deepEqual(api.calls[0].body, { field: "cv", filename: "cv.pdf", mimeType: "application/pdf", size: 5 });
  assert.equal(api.calls[1].method, "PUT");
  assert.equal(api.calls[1].headers.get("x-amz-acl"), "private");
  assert.equal(api.calls[1].body, "hello");
  assert.deepEqual(value, { key: "forms/tmp/101/01jf3q7r.pdf", url: "https://uploads.test/bucket/file", filename: "cv.pdf", mimeType: "application/pdf", size: 5 });
});

test("createFormsClient supports adapter usage", async () => {
  const client = createFormsClient({ adapter: { getFormById: async () => fixture } });
  const form = await client.getFormById({ formId: 101 });
  assert.equal(form.name, "contact");
});
