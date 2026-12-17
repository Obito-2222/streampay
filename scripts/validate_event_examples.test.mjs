import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, cpSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  validateExampleAgainstSchema,
  validateExampleRegistry,
} from "./validate_event_examples.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const V1 = path.join(REPO_ROOT, "schemas", "events", "v1");

describe("event example registry", () => {
  it("has a valid checked-in example for every v1 event type", () => {
    const problems = validateExampleRegistry();
    assert.deepEqual(problems, []);
  });

  it("fails when an example is deliberately broken", () => {
    const schemaPath = path.join(V1, "events", "stream_created.json");
    const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
    const example = JSON.parse(
      readFileSync(path.join(V1, "examples", "stream_created.json"), "utf8")
    );
    assert.deepEqual(validateExampleAgainstSchema(example, schema, schema), []);

    // Wrong type for a required field.
    const wrongType = { ...example, deposit: "not-an-integer" };
    assert.ok(
      validateExampleAgainstSchema(wrongType, schema, schema).some((e) => /expected type integer/.test(e))
    );

    // Missing required field.
    const missing = { ...example };
    delete missing.sender;
    assert.ok(
      validateExampleAgainstSchema(missing, schema, schema).some((e) => /missing required property 'sender'/.test(e))
    );

    // Unexpected field (additionalProperties: false).
    const extra = { ...example, unexpected: true };
    assert.ok(
      validateExampleAgainstSchema(extra, schema, schema).some((e) => /unexpected property/.test(e))
    );
  });

  it("fails when a new event type has no example", () => {
    const { tmpdir } = os;
    const dir = mkdtempSync(path.join(tmpdir(), "event-examples-"));
    try {
      cpSync(path.join(REPO_ROOT, "schemas", "events", "v1"), path.join(dir, "v1"), { recursive: true });
      // Add an event to the catalogue without an example fixture.
      const catalogPath = path.join(dir, "v1", "catalog.json");
      const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
      catalog.events.push({ event_key: "new_event_without_example" });
      writeFileSync(catalogPath, JSON.stringify(catalog));
      cpSync(
        path.join(dir, "v1", "events", "stream_created.json"),
        path.join(dir, "v1", "events", "new_event_without_example.json")
      );
      const problems = validateExampleRegistry({ schemasDir: dir });
      assert.ok(problems.some((p) => /new_event_without_example: missing example/.test(p)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
