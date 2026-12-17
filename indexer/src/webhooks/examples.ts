/**
 * Read-only example-payload registry (#876).
 *
 * Examples live in the repository at `schemas/events/<version>/examples/`
 * (one JSON file per event key) and are validated against the canonical JSON
 * Schema in CI by `scripts/validate_event_examples.mjs`. This module only
 * reads them — the HTTP API never accepts writes.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SUPPORTED_VERSIONS = ["v1"] as const;
export type ExampleVersion = (typeof SUPPORTED_VERSIONS)[number];

/** Resolve the `schemas/events` directory from both `src/` (tsx) and `dist/`. */
export function eventSchemasDir(): string {
  if (process.env.EVENT_SCHEMAS_DIR) return process.env.EVENT_SCHEMAS_DIR;
  const here = path.dirname(fileURLToPath(import.meta.url));
  // indexer/src/webhooks or indexer/dist/webhooks -> repo root is three levels up.
  return path.resolve(here, "..", "..", "..", "schemas", "events");
}

export function supportedSchemaVersions(): string[] {
  const dir = eventSchemasDir();
  return SUPPORTED_VERSIONS.filter((version) => existsSync(path.join(dir, version, "examples")));
}

/** Accept `v1`, `1`, or `V1`; returns the canonical `v1` or `null` if unknown. */
export function normalizeExampleVersion(raw: unknown): ExampleVersion | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const text = String(raw).trim().toLowerCase();
  const canonical = /^\d+$/.test(text) ? `v${text}` : text;
  return (SUPPORTED_VERSIONS as readonly string[]).includes(canonical) ? (canonical as ExampleVersion) : null;
}

export function schemaVersionNumber(version: ExampleVersion): number {
  return Number(version.slice(1));
}

/** Event keys with a checked-in example for `version`, sorted. */
export function listExampleEventTypes(version: ExampleVersion): string[] {
  const dir = path.join(eventSchemasDir(), version, "examples");
  if (!existsSync(dir)) return [];
  return readdirExampleFiles(dir).sort();
}

function readdirExampleFiles(dir: string): string[] {
  // Read synchronously; the directory is small (one file per event type) and
  // read-only at runtime.
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length));
}

export interface ExampleRegistrySummary {
  currentVersion: ExampleVersion;
  schemaVersion: number;
  supportedVersions: string[];
  versions: Record<string, string[]>;
}

export function listExamples(): ExampleRegistrySummary {
  const versions = supportedSchemaVersions();
  const map: Record<string, string[]> = {};
  for (const version of versions) map[version] = listExampleEventTypes(version as ExampleVersion);
  const current = (versions.includes("v1") ? "v1" : (versions[versions.length - 1] ?? "v1")) as ExampleVersion;
  return {
    currentVersion: current,
    schemaVersion: schemaVersionNumber(current),
    supportedVersions: versions,
    versions: map,
  };
}

/** Read one example payload, or `null` when the version or event has no fixture. */
export function readExample(version: ExampleVersion, eventType: string): unknown | null {
  if (!/^[a-z0-9_]+$/.test(eventType)) return null;
  const file = path.join(eventSchemasDir(), version, "examples", `${eventType}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}
