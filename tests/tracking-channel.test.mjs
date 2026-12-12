import assert from "node:assert/strict";
import { test } from "node:test";

import { channelTrackingEventBody } from "../dist/next/tracking-provider.js";

test("tracking events are sent to the Channel API as name, visitor, page and properties", () => {
  const body = channelTrackingEventBody({
    event: "page_view",
    timestamp: new Date("2030-01-01T10:00:00Z"),
    url: "https://store.example.test/en/shoes",
    title: "Shoes",
    referrer: "https://search.test/",
    visitorId: "v_1",
    userId: 7,
    utm: { source: "news" },
    metadata: { page: { id: 3 } },
  });
  assert.deepEqual(body, {
    name: "page_view",
    visitorId: "v_1",
    url: "https://store.example.test/en/shoes",
    title: "Shoes",
    referrer: "https://search.test/",
    utm: { source: "news" },
    occurredAt: "2030-01-01T10:00:00.000Z",
    userId: 7,
    properties: { page: { id: 3 } },
  });
  assert.deepEqual(channelTrackingEventBody({ event: "add_to_cart" }), { name: "add_to_cart", properties: {} });
});
