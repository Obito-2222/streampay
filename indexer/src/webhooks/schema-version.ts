/**
 * Webhook payload schema version (#876).
 *
 * The version is carried on every delivered envelope as `schemaVersion` and
 * identifies which registry schema (`schemas/events/v1/`) the `payload` object
 * conforms to. v1 is additive-only: new fields may appear, existing fields
 * keep their meaning. A breaking shape change needs a new registry version.
 */
export const CURRENT_EVENT_SCHEMA_VERSION = 1;

/** Normalize a stored/carried version; unknown values fall back to the current v1. */
export function schemaVersionOrCurrent(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : CURRENT_EVENT_SCHEMA_VERSION;
}
