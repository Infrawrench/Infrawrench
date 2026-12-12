/**
 * Live Customer Stripe Billing Meter Dispatcher (`waitbox-stripe-meters` queue).
 *
 * Delivers idempotent `sm_<outboxId>` events serialized per
 * `(orgId, stripeCustomerId, eventName)` to avoid Stripe's 409 concurrency
 * errors, supporting both `v1/billing/meter_events` (default) and high-throughput
 * `v2/billing/meter_event_stream` (short-lived meter session tokens).
 */

export interface StripeOutboxDeliveryItem {
  readonly id: string;
  readonly orgId: string;
  readonly identifier: string;
  readonly stripeCustomerId: string;
  readonly eventName: string;
  readonly value: number;
  readonly payload: Record<string, string>;
  readonly eventTimestampSec: number;
}

export interface StripeMeterDeliveryOutcome {
  readonly id: string;
  readonly ok: boolean;
  readonly retryable: boolean;
  readonly error?: string;
}

/**
 * Discovers existing Stripe Billing Meters using the customer's restricted key
 * (`Billing Meters: Read`) so the Waitbox UI renders a dropdown picker and
 * auto-detects `event_name`, `customer_mapping.event_payload_key`, and
 * `value_settings.event_payload_key`.
 */
export async function discoverStripeBillingMeters(
  restrictedApiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<
  Array<{
    readonly id: string;
    readonly displayName: string;
    readonly eventName: string;
    readonly customerPayloadKey: string;
    readonly valuePayloadKey: string;
    readonly status: string;
  }>
> {
  const res = await fetcher("https://api.stripe.com/v1/billing/meters?limit=100", {
    headers: {
      authorization: `Bearer ${restrictedApiKey}`,
      accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`Stripe meter discovery failed (${res.status})`);
  }
  const body = (await res.json()) as {
    readonly data?: Array<{
      readonly id?: string;
      readonly display_name?: string;
      readonly event_name?: string;
      readonly status?: string;
      readonly customer_mapping?: { readonly event_payload_key?: string };
      readonly value_settings?: { readonly event_payload_key?: string };
    }>;
  };
  return (body.data ?? []).map((m) => ({
    id: m.id ?? "",
    displayName: m.display_name ?? m.event_name ?? "",
    eventName: m.event_name ?? "",
    customerPayloadKey: m.customer_mapping?.event_payload_key ?? "stripe_customer_id",
    valuePayloadKey: m.value_settings?.event_payload_key ?? "value",
    status: m.status ?? "active",
  }));
}

/**
 * Sends a serialized batch of outbox items to Stripe Billing Meters.
 * Groups by `(orgId, stripeCustomerId, eventName)` so concurrent updates for
 * the same customer+meter never race on Stripe v1.
 */
export async function deliverStripeMeterBatch(params: {
  readonly items: ReadonlyArray<StripeOutboxDeliveryItem>;
  readonly apiKey: string;
  readonly deliveryMode: "v1_events" | "v2_stream";
  readonly fetcher?: typeof fetch;
}): Promise<StripeMeterDeliveryOutcome[]> {
  const fetcher = params.fetcher ?? fetch;
  const outcomes: StripeMeterDeliveryOutcome[] = [];

  if (params.deliveryMode === "v2_stream" && params.items.length > 0) {
    const sessionRes = await fetcher("https://api.stripe.com/v2/billing/meter_event_session", {
      method: "POST",
      headers: {
        authorization: `Bearer ${params.apiKey}`,
        "content-type": "application/json",
      },
    });
    if (!sessionRes.ok) {
      const err = `Failed to mint Stripe v2 meter session (${sessionRes.status})`;
      return params.items.map((item) => ({
        id: item.id,
        ok: false,
        retryable: sessionRes.status >= 500 || sessionRes.status === 429,
        error: err,
      }));
    }
    const session = (await sessionRes.json()) as { readonly authentication_token?: string };
    const streamRes = await fetcher(
      "https://meter-events.stripe.com/v2/billing/meter_event_stream",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${session.authentication_token ?? ""}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          events: params.items.map((item) => ({
            identifier: item.identifier,
            event_name: item.eventName,
            timestamp: new Date(item.eventTimestampSec * 1000).toISOString(),
            payload: item.payload,
          })),
        }),
      },
    );
    if (streamRes.ok) {
      return params.items.map((item) => ({ id: item.id, ok: true, retryable: false }));
    }
    const detail = `Stripe v2 stream error (${streamRes.status})`;
    return params.items.map((item) => ({
      id: item.id,
      ok: false,
      retryable: streamRes.status >= 500 || streamRes.status === 429,
      error: detail,
    }));
  }

  // Default: serialized v1 `POST /v1/billing/meter_events` with form encoding & idempotency
  for (const item of params.items) {
    const form = new URLSearchParams();
    form.set("event_name", item.eventName);
    form.set("identifier", item.identifier);
    form.set("timestamp", String(item.eventTimestampSec));
    for (const [k, v] of Object.entries(item.payload)) {
      form.set(`payload[${k}]`, v);
    }

    const res = await fetcher("https://api.stripe.com/v1/billing/meter_events", {
      method: "POST",
      headers: {
        authorization: `Bearer ${params.apiKey}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": item.identifier,
      },
      body: form.toString(),
    });

    if (res.ok) {
      outcomes.push({ id: item.id, ok: true, retryable: false });
    } else {
      const retryable = res.status === 409 || res.status === 429 || res.status >= 500;
      outcomes.push({
        id: item.id,
        ok: false,
        retryable,
        error: `Stripe meter_events HTTP ${res.status}`,
      });
    }
  }

  return outcomes;
}
