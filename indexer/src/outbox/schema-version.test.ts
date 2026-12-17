import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";

import { StreamStore } from "../store.js";
import { createApp } from "../index.js";
import type { DecodedEvent } from "../types.js";
import { OutboxDispatcher } from "./dispatcher.js";
import { OutboxMetrics } from "./metrics.js";
import { buildOutboxEnvelope } from "./http-transport.js";
import type { OutboxIntent } from "./types.js";
import type { OutboxTransport } from "./transport.js";
import { buildWebhookEnvelope } from "../webhooks/dispatcher.js";
import { CURRENT_EVENT_SCHEMA_VERSION } from "../webhooks/schema-version.js";

function decodedEvent(id: string, ledger: number, name = "stream_created", schemaVersion?: number): DecodedEvent {
  return {
    id,
    pagingToken: `cursor-${ledger}-${id}`,
    ledger,
    ledgerClosedAt: "2026-01-01T00:00:00.000Z",
    contractId: "C" + "X".repeat(54),
    name,
    streamId: "1",
    data: { sender: "G" + "A".repeat(55), deposit: "1000000" },
    schemaVersion,
  };
}

async function withServer(store: StreamStore, fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp(store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function getJson(url: string): Promise<{ status: number; data: any }> {
  const res = await fetch(url);
  return { status: res.status, data: await res.json() };
}

describe("webhook payload schema versioning (#876)", () => {
  it("outbox envelope carries schemaVersion and eventType without dropping v1 fields", async () => {
    const store = new StreamStore(":memory:");
    try {
      const delivered: OutboxIntent[] = [];
      const capture: OutboxTransport = async (intent) => {
        delivered.push(intent);
        return { ok: true, status: 200 };
      };
      store.outbox.createConsumer({ id: "push-a", kind: "push", url: "https://example.invalid/hook" });
      store.ingest(decodedEvent("ev-1", 10));
      const dispatcher = new OutboxDispatcher(store.outbox, capture, new OutboxMetrics(), { batchSize: 10 });
      const report = await dispatcher.drainAll();
      assert.equal(report.delivered, 1);
      assert.equal(delivered.length, 1);
      const intent = delivered[0];
      assert.equal(intent.schema_version, CURRENT_EVENT_SCHEMA_VERSION);
      assert.equal(intent.name, "stream_created");

      const envelope = buildOutboxEnvelope(intent, 1_700_000_000);
      assert.equal(envelope.schemaVersion, 1);
      assert.equal(envelope.eventType, "stream_created");
      // Historical v1 keys remain present unchanged for existing consumers.
      assert.equal(envelope.event_type, "stream_created");
      assert.equal(envelope.delivery_id, intent.idempotency_key);
      assert.equal(envelope.event_id, "ev-1");
      assert.deepEqual(envelope.payload, intent.payload);
    } finally {
      store.close();
    }
  });

  it("replaying an old dead-letter intent keeps its original schemaVersion", () => {
    const store = new StreamStore(":memory:");
    try {
      store.outbox.createConsumer({
        id: "push-a",
        kind: "push",
        url: "https://example.invalid/hook",
        max_attempts: 1,
      });
      store.ingest(decodedEvent("ev-1", 10));
      // Simulate an entry written under an older version than the current one.
      store.db.prepare("UPDATE outbox_events SET schema_version = ? WHERE event_id = ?").run(2, "ev-1");
      const id = store.outbox.dueIntents("push-a", 10, Date.now())[0];
      const token = store.outbox.claimToken();
      store.outbox.claimIntent(id, token, Date.now());
      assert.equal(store.outbox.recordFailure(id, token, "boom", 1, Date.now()), "dead");
      assert.equal(store.outbox.getIntent(id)?.schema_version, 2);
      assert.equal(store.outbox.replayIntent(id), true);
      const replayed = store.outbox.getIntent(id);
      assert.ok(replayed);
      assert.equal(replayed.state, "pending");
      assert.equal(replayed.schema_version, 2);
      assert.equal(buildOutboxEnvelope(replayed, 1).schemaVersion, 2);
    } finally {
      store.close();
    }
  });

  it("legacy webhook envelope carries schemaVersion/eventType and DLQ replay preserves schemaVersion", () => {
    const store = new StreamStore(":memory:");
    try {
      const ep = store.webhooks.createEndpoint({ url: "https://example.invalid/hook", events: ["*"] });
      store.webhooks.queueDeliveriesForEvent({
        id: "ev-1",
        name: "stream_created",
        streamId: "1",
        ledgerClosedAt: "2026-01-01T00:00:00Z",
        data: { deposit: "1000000" },
        schemaVersion: 1,
      });
      const delivery = store.webhooks.listDeliveries(10)[0];
      assert.equal(delivery.event_type, "stream_created");
      assert.equal(delivery.schema_version, 1);
      const envelope = buildWebhookEnvelope(delivery, 1_700_000_000);
      assert.equal(envelope.eventType, "stream_created");
      assert.equal(envelope.event_type, "stream_created");
      assert.equal(envelope.schemaVersion, 1);

      // Force the delivery through its retry budget into the DLQ and replay it.
      for (let attempt = 1; attempt <= 5; attempt++) {
        store.webhooks.recordDeliveryFailure(delivery.id, 500, "boom", 1);
      }
      const dlq = store.webhooks.listDLQ(10);
      assert.equal(dlq.length, 1);
      assert.equal(dlq[0].endpoint_id, ep.id);
      assert.equal(dlq[0].schema_version, 1);
      assert.equal(store.webhooks.replayDLQItem(dlq[0].id), true);
      const pending = store.webhooks.listDeliveries(10).find((d) => d.id !== delivery.id);
      assert.ok(pending);
      assert.equal(pending.schema_version, 1);
      assert.equal(buildWebhookEnvelope(pending, 2).schemaVersion, 1);
    } finally {
      store.close();
    }
  });

  it("example registry API lists versions, serves examples, and 404s unknown versions", async () => {
    const store = new StreamStore(":memory:");
    try {
      await withServer(store, async (base) => {
        const list = await getJson(`${base}/api/webhooks/examples`);
        assert.equal(list.status, 200);
        assert.deepEqual(list.data.supportedVersions, ["v1"]);
        assert.equal(list.data.currentVersion, "v1");
        assert.ok(list.data.versions.v1.includes("stream_created"));
        assert.ok(list.data.versions.v1.includes("governance_action_executed"));

        const v1 = await getJson(`${base}/api/webhooks/examples/v1`);
        assert.equal(v1.status, 200);
        assert.equal(v1.data.schemaVersion, 1);
        assert.ok(v1.data.eventTypes.includes("withdrawn"));

        const example = await getJson(`${base}/api/webhooks/examples/v1/stream_created`);
        assert.equal(example.status, 200);
        assert.equal(example.data.eventType, "stream_created");
        assert.equal(example.data.schemaVersion, 1);
        assert.equal(typeof example.data.example.sender, "string");
        assert.equal(typeof example.data.example.deposit, "number");

        const viaQuery = await getJson(`${base}/api/webhooks/examples?version=v1&eventType=stream_created`);
        assert.equal(viaQuery.status, 200);
        assert.deepEqual(viaQuery.data, example.data);

        const badVersion = await getJson(`${base}/api/webhooks/examples/v9`);
        assert.equal(badVersion.status, 404);
        assert.match(badVersion.data.error, /unknown schema version/);
        assert.deepEqual(badVersion.data.supportedVersions, ["v1"]);

        const badQueryVersion = await getJson(`${base}/api/webhooks/examples?version=v9`);
        assert.equal(badQueryVersion.status, 404);
        assert.deepEqual(badQueryVersion.data.supportedVersions, ["v1"]);

        const badEvent = await getJson(`${base}/api/webhooks/examples/v1/not_an_event`);
        assert.equal(badEvent.status, 404);
        assert.ok(badEvent.data.eventTypes.includes("stream_created"));
      });
    } finally {
      store.close();
    }
  });
});
