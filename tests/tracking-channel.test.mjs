import assert from "node:assert/strict";
import { test } from "node:test";

import { channelTrackingEventBody } from "../dist/next/tracking-provider.js";

test("tracking events are sent to the Channel API as event, timestamp, visitor, page and metadata", () => {
  const body = channelTrackingEventBody({
    event: "page_view",
    timestamp: new Date("2030-01-01T10:00:00Z"),
    url: "https://store.example.test/en/shoes",
    title: "Shoes",
    referrer: "https://search.test/",
    visitorId: "5b0c6f1e-8d2a-4c3b-9f7e-1a2b3c4d5e6f",
    userId: 7,
    utm: { source: "news" },
    metadata: { page: { id: 3 } },
  });
  assert.deepEqual(body, {
    event: "page_view",
    timestamp: "2030-01-01T10:00:00.000Z",
    visitorId: "5b0c6f1e-8d2a-4c3b-9f7e-1a2b3c4d5e6f",
    url: "https://store.example.test/en/shoes",
    title: "Shoes",
    referrer: "https://search.test/",
    utm: { source: "news" },
    metadata: { page: { id: 3 } },
  });
  const minimal = channelTrackingEventBody({ event: "add_to_cart" });
  assert.equal(minimal.event, "add_to_cart");
  assert.ok(!Number.isNaN(Date.parse(minimal.timestamp)), "the timestamp defaults to now");
  assert.deepEqual(Object.keys(minimal), ["event", "timestamp"]);
});
