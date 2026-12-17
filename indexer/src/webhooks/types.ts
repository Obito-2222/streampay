export interface WebhookEndpoint {
  id: string;
  url: string;
  secret: string;
  previous_secret?: string | null;
  events: string[];
  status: "active" | "disabled";
  created_at: string;
  updated_at: string;
}

export interface WebhookEventEnvelope {
  event_id: string;
  event_type: string;
  /** camelCase alias of `event_type` (#876); both keys are always present. */
  eventType: string;
  /** Registry payload schema version for `payload` (#876). */
  schemaVersion: number;
  /** `null` for events that are not about a stream (fee, governance, oracle,
   *  policy and index events). The key is always present. */
  stream_id: string | null;
  timestamp: number;
  payload: Record<string, unknown>;
}

export interface WebhookAttemptRecord {
  attempt: number;
  timestamp: number;
  status_code?: number;
  error?: string;
  duration_ms: number;
}

export interface WebhookDelivery {
  id: string;
  endpoint_id: string;
  event_id: string;
  stream_id: string | null;
  event_type: string;
  payload: Record<string, unknown>;
  /** Schema version captured at enqueue time; kept as-is for retries and replay. */
  schema_version: number;
  attempt: number;
  status: "pending" | "delivered" | "failed" | "dead_letter";
  status_code?: number;
  error?: string;
  next_retry_at?: number;
  history: WebhookAttemptRecord[];
  created_at: string;
  completed_at?: string;
}

export interface WebhookDeadLetterItem {
  id: string;
  delivery_id: string;
  endpoint_id: string;
  event_id: string;
  stream_id: string | null;
  event_type: string;
  payload: Record<string, unknown>;
  /** Original schema version of the dead-lettered delivery (#876). */
  schema_version: number;
  attempts_count: number;
  last_error: string;
  last_status_code?: number;
  created_at: string;
  replayed_at?: string;
}
