#!/usr/bin/env node
// Generates synthetic example payloads for every v1 event schema (#876).
//
// One checked-in fixture per event type at `schemas/events/v1/examples/<key>.json`.
// The fixtures are deterministic and deliberately synthetic: placeholder
// addresses, small round amounts, and zero-byte hashes — never real addresses
// or secrets. `scripts/validate_event_examples.mjs` validates them against the
// canonical schema in CI so examples cannot drift.
//
// Usage: node scripts/generate_event_examples.mjs [--check]

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMAS_DIR = path.join(REPO_ROOT, "schemas", "events");

// Synthetic StrKey placeholders (all-zero ed25519 key / all-zero contract id).
export const SYNTHETIC_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
export const SYNTHETIC_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const ZERO_HASH_BASE64 = Buffer.alloc(32, 0).toString("base64");

function resolveRef(ref, root) {
  if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
  let node = root;
  for (const part of ref.slice(2).split("/")) node = node?.[part];
  if (node === undefined) throw new Error(`unresolved $ref ${ref}`);
  return node;
}

function pickInteger(schema, nameHint) {
  const soroban = schema["x-soroban-type"];
  const hasMax = typeof schema.maximum === "number";
  const min = typeof schema.minimum === "number" ? schema.minimum : 0;
  let value;
  if (["fee_bps", "repayment_bps", "version", "from_version", "to_version", "threshold", "signature_count"].includes(nameHint)) {
    value = 250;
  } else if (/(_time|_at|_deadline|unlock_time|executable_after|executable_at|effective_from)$/.test(nameHint)) {
    value = 1_700_000_000;
  } else if (/(duration|interval|window|seconds|period)/.test(nameHint)) {
    value = 86_400;
  } else if (/(^|_)(id|ids)$/.test(nameHint) || nameHint.endsWith("_index")) {
    value = 1;
  } else if (soroban === "u32") {
    value = 10;
  } else {
    value = 1_000_000;
  }
  if (hasMax && value > schema.maximum) value = schema.maximum;
  if (value < min) value = min;
  return value;
}

function synthesize(schema, root, nameHint = "") {
  if (schema === true || schema === undefined) return null;
  if (schema === false) throw new Error("cannot synthesize a false schema");
  if (schema.$ref) return synthesize(resolveRef(schema.$ref, root), root, nameHint);
  if (Object.prototype.hasOwnProperty.call(schema, "const")) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (Array.isArray(schema.oneOf)) return synthesize(schema.oneOf[0], root, nameHint);
  if (Array.isArray(schema.anyOf)) {
    // Prefer a non-null branch so optional fields are exercised with real data.
    const nonNull = schema.anyOf.find((b) => b.type !== "null") ?? schema.anyOf[0];
    return synthesize(nonNull, root, nameHint);
  }
  if (Array.isArray(schema.prefixItems)) {
    return schema.prefixItems.map((item, i) => synthesize(item, root, `${nameHint}[${i}]`));
  }
  const type = schema.type;
  if (type === undefined && schema.properties) {
    const out = {};
    for (const [key, prop] of Object.entries(schema.properties)) {
      out[key] = synthesize(prop, root, key);
    }
    return out;
  }
  if (type === "null") return null;
  if (type === "boolean") return true;
  if (type === "integer") return pickInteger(schema, nameHint);
  if (type === "number") return 1;
  if (type === "string") {
    if (schema.contentEncoding === "base64") return ZERO_HASH_BASE64;
    if (schema["x-soroban-type"] === "Address") {
      return /(token|contract|target)/.test(nameHint) ? SYNTHETIC_CONTRACT : SYNTHETIC_ACCOUNT;
    }
    return "synthetic";
  }
  if (type === "array") {
    if (Array.isArray(schema.prefixItems)) {
      return schema.prefixItems.map((item, i) => synthesize(item, root, `${nameHint}[${i}]`));
    }
    if (schema.items) return [synthesize(schema.items, root, nameHint.replace(/s$/, ""))];
    return [];
  }
  if (type === "object") {
    const out = {};
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      out[key] = synthesize(prop, root, key);
    }
    return out;
  }
  throw new Error(`unsupported schema type ${JSON.stringify(type)}`);
}

function main() {
  const check = process.argv.slice(2).includes("--check");
  const versionDir = path.join(SCHEMAS_DIR, "v1");
  const catalog = JSON.parse(readFileSync(path.join(versionDir, "catalog.json"), "utf8"));
  const examplesDir = path.join(versionDir, "examples");
  mkdirSync(examplesDir, { recursive: true });
  const drift = [];
  for (const entry of catalog.events) {
    const key = entry.event_key;
    const schema = JSON.parse(readFileSync(path.join(versionDir, "events", `${key}.json`), "utf8"));
    const example = synthesize(schema, schema, key);
    const body = `${JSON.stringify(example, null, 2)}\n`;
    const target = path.join(examplesDir, `${key}.json`);
    if (existsSync(target) && readFileSync(target, "utf8") === body) continue;
    if (check) {
      drift.push(path.relative(REPO_ROOT, target));
      continue;
    }
    writeFileSync(target, body);
    console.log(`wrote ${path.relative(REPO_ROOT, target)}`);
  }
  if (drift.length > 0) {
    console.error(`event examples are stale:\n  ${drift.join("\n  ")}\nrun: node scripts/generate_event_examples.mjs`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
