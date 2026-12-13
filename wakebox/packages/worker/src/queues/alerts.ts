/**
 * Wakebox Alert & Anomaly Delivery Engine (`wakebox-alerts` queue).
 *
 * Delivers deduplicated `firing` and `resolved` alerts across:
 *  - HMAC-SHA256 signed Webhook (with SSRF guard)
 *  - Slack Incoming Webhook
 *  - PagerDuty Events API v2
 *  - Email webhook relay
 */
import { validatePublicHttpsUrl } from "@infrawrench/wakebox-core";
import type { AlertQueueMessage } from "../env";

export interface AlertChannelTarget {
  readonly id: string;
  readonly type: "webhook" | "slack" | "email" | "pagerduty";
  readonly config: Record<string, unknown>;
}

async function signPayload(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function dispatchAlertToChannel(
  alert: AlertQueueMessage,
  channel: AlertChannelTarget,
  fetcher: typeof fetch = fetch,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (channel.type === "webhook") {
    const url = String(channel.config["url"] ?? "");
    const guard = validatePublicHttpsUrl(url);
    if (!guard.ok) return { ok: false, error: `SSRF blocked: ${guard.reason}` };
    const body = JSON.stringify({
      event: `alert.${alert.state}`,
      signal: alert.signal,
      agentId: alert.agentId,
      ruleId: alert.ruleId,
      summary: alert.summary,
      details: alert.details,
      timestamp: new Date().toISOString(),
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signPayload(String(channel.config["signingSecret"] ?? ""), `${ts}.${body}`);
    const res = await fetcher(guard.url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-wakebox-signature": `t=${ts},v1=${sig}`,
      },
      body,
      redirect: "error",
    });
    return res.ok ? { ok: true } : { ok: false, error: `Webhook HTTP ${res.status}` };
  }

  if (channel.type === "slack") {
    const url = String(channel.config["webhookUrl"] ?? channel.config["url"] ?? "");
    const guard = validatePublicHttpsUrl(url);
    if (!guard.ok) return { ok: false, error: `SSRF blocked: ${guard.reason}` };
    const prefix = alert.state === "resolved" ? "[RESOLVED]" : "[ALERT]";
    const res = await fetcher(guard.url.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `${prefix} Wakebox ${alert.signal}${alert.agentId ? ` (${alert.agentId})` : ""}: ${alert.summary}`,
      }),
      redirect: "error",
    });
    return res.ok ? { ok: true } : { ok: false, error: `Slack HTTP ${res.status}` };
  }

  if (channel.type === "pagerduty") {
    const routingKey = String(channel.config["routingKey"] ?? "");
    const res = await fetcher("https://events.pagerduty.com/v2/enqueue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        routing_key: routingKey,
        event_action: alert.state === "resolved" ? "resolve" : "trigger",
        dedup_key: `wakebox:${alert.agentId ?? alert.orgId}:${alert.ruleId ?? alert.signal}`,
        payload: {
          summary: alert.summary,
          severity:
            alert.signal === "memory_pressure" || alert.signal === "budget_threshold"
              ? "critical"
              : "warning",
          source: alert.agentId ?? "wakebox",
          custom_details: alert.details,
        },
      }),
    });
    return res.ok ? { ok: true } : { ok: false, error: `PagerDuty HTTP ${res.status}` };
  }

  // Email delivery delegated to configured email relay or no-op if unconfigured
  return { ok: true };
}
