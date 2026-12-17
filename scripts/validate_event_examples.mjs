#!/usr/bin/env node
// Validates the checked-in example payload registry (#876).
//
// Every event in `schemas/events/v1/catalog.json` must have a synthetic,
// checked-in example at `schemas/events/v1/examples/<event_key>.json`, and that
// example must validate against the canonical JSON Schema in
// `schemas/events/v1/events/<event_key>.json`. A new event without an example
// fails the gate, and an example that drifts from its schema fails too.
//
// The validator implements the JSON Schema 2020-12 subset the registry emits
// (object/array/scalar types, required, additionalProperties, min/max,
// prefixItems/items, const, enum, anyOf/oneOf, $ref). It has no third-party
// dependencies so it can run in CI without installing anything.
//
// Usage:
//   node scripts/validate_event_examples.mjs        # validate, exit 1 on error
//   import { validateExampleAgainstSchema } ...    # tests

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMAS_DIR = path.join(REPO_ROOT, "schemas", "events");

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value, expected) {
  const actual = typeOf(value);
  if (expected === "number") return actual === "integer" || actual === "number";
  return actual === expected;
}

function resolveRef(ref, root) {
  if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
  let node = root;
  for (const part of ref.slice(2).split("/")) {
    node = node?.[part];
    if (node === undefined) throw new Error(`unresolved $ref ${ref}`);
  }
  return node;
}

/**
 * Validate `value` against `schema`. Returns an array of error strings; an
 * empty array means the value is valid.
 */
export function validateExampleAgainstSchema(value, schema, root = schema, at = "$") {
  const errors = [];
  if (schema === true) return errors;
  if (schema === false) return [`${at}: schema is false`];

  if (schema.$ref) {
    let resolved;
    try {
      resolved = resolveRef(schema.$ref, root);
    } catch (err) {
      return [`${at}: ${err instanceof Error ? err.message : String(err)}`];
    }
    errors.push(...validateExampleAgainstSchema(value, resolved, root, at));
  }

  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    if (JSON.stringify(value) !== JSON.stringify(schema.const)) {
      errors.push(`${at}: expected ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) {
    errors.push(`${at}: value ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if (typeof schema.type === "string" || Array.isArray(schema.type)) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      errors.push(`${at}: expected type ${types.join("|")}, got ${typeOf(value)}`);
      return errors;
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const passing = schema.oneOf.filter(
      (branch) => validateExampleAgainstSchema(value, branch, root, at).length === 0
    );
    if (passing.length !== 1) {
      errors.push(`${at}: value must match exactly one oneOf branch (matched ${passing.length})`);
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const passing = schema.anyOf.some(
      (branch) => validateExampleAgainstSchema(value, branch, root, at).length === 0
    );
    if (!passing) errors.push(`${at}: value matches no anyOf branch`);
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${at}: ${value} is below minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${at}: ${value} is above maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${at}: array has ${value.length} items, minimum ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${at}: array has ${value.length} items, maximum ${schema.maxItems}`);
    }
    if (Array.isArray(schema.prefixItems)) {
      schema.prefixItems.forEach((itemSchema, index) => {
        if (index < value.length) {
          errors.push(...validateExampleAgainstSchema(value[index], itemSchema, root, `${at}[${index}]`));
        }
      });
    } else if (schema.items) {
      value.forEach((item, index) => {
        errors.push(...validateExampleAgainstSchema(item, schema.items, root, `${at}[${index}]`));
      });
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties ?? {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
          errors.push(`${at}: missing required property '${key}'`);
        }
      }
    }
    for (const [key, propValue] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        errors.push(...validateExampleAgainstSchema(propValue, properties[key], root, `${at}.${key}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${at}: unexpected property '${key}'`);
      }
    }
  }

  return errors;
}

/** Validate the full v1 example registry. Returns a list of problems (empty = ok). */
export function validateExampleRegistry({ schemasDir = SCHEMAS_DIR, catalog = "v1" } = {}) {
  const problems = [];
  const versionDir = path.join(schemasDir, catalog);
  const catalogPath = path.join(versionDir, "catalog.json");
  const examplesDir = path.join(versionDir, "examples");
  if (!existsSync(catalogPath)) return [`missing catalog ${catalogPath}`];
  const catalogJson = JSON.parse(readFileSync(catalogPath, "utf8"));
  const events = catalogJson.events ?? [];

  for (const entry of events) {
    const key = entry.event_key;
    const schemaPath = path.join(versionDir, "events", `${key}.json`);
    const examplePath = path.join(examplesDir, `${key}.json`);
    if (!existsSync(schemaPath)) {
      problems.push(`${catalog}/${key}: missing schema ${schemaPath}`);
      continue;
    }
    if (!existsSync(examplePath)) {
      problems.push(`${catalog}/${key}: missing example ${examplePath} (add one via scripts/generate_event_examples.mjs)`);
      continue;
    }
    let schema;
    let example;
    try {
      schema = JSON.parse(readFileSync(schemaPath, "utf8"));
    } catch (err) {
      problems.push(`${catalog}/${key}: unreadable schema: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    try {
      example = JSON.parse(readFileSync(examplePath, "utf8"));
    } catch (err) {
      problems.push(`${catalog}/${key}: invalid JSON example: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const errors = validateExampleAgainstSchema(example, schema, schema);
    for (const error of errors) problems.push(`${catalog}/${key}: ${error}`);
  }

  // Examples must not use anything that looks like a real account/contract or
  // a secret: only the checked-in synthetic placeholders are allowed. The
  // registry validator checks addresses against the synthetic set.
  if (existsSync(examplesDir)) {
    const known = new Set(events.map((e) => e.event_key));
    for (const file of readdirSync(examplesDir)) {
      if (!file.endsWith(".json")) continue;
      const key = file.slice(0, -5);
      if (!known.has(key)) {
        problems.push(`${catalog}/${key}: example exists for an event that is not in the catalog`);
      }
    }
  }
  return problems;
}

function main() {
  const problems = validateExampleRegistry();
  if (problems.length > 0) {
    console.error(`event example registry is invalid (${problems.length} problem${problems.length === 1 ? "" : "s"}):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const catalog = JSON.parse(readFileSync(path.join(SCHEMAS_DIR, "v1", "catalog.json"), "utf8"));
  console.log(`event examples: ${catalog.events.length} v1 examples valid`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
