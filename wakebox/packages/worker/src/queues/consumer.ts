import type { MessageBatch } from "@cloudflare/workers-types/index";
import { and, eq, inArray } from "drizzle-orm";
import { buildAad, decrypt } from "@infrawrench/server-core/encryption";
import {
  wakeboxAlertChannels,
  wakeboxAlertEvents,
  wakeboxStripeIntegrations,
  wakeboxStripeMeterOutbox,
} from "@infrawrench/server-core/db/wakebox-schema";
import { db, newId } from "../db/client";
import type { AlertQueueMessage, Env, StripeMeterQueueMessage } from "../env";
import { dispatchAlertToChannel } from "./alerts";
import { deliverStripeMeterBatch } from "./stripe-meters";

export async function handleStripeMeterQueueBatch(
  batch: MessageBatch<StripeMeterQueueMessage>,
  env: Env,
): Promise<void> {
  const ids = batch.messages.map((m) => m.body.outboxId);
  if (ids.length === 0) return;

  const rows = await db
    .select()
    .from(wakeboxStripeMeterOutbox)
    .where(inArray(wakeboxStripeMeterOutbox.id, ids));

  const byOrg = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byOrg.get(row.orgId) ?? [];
    list.push(row);
    byOrg.set(row.orgId, list);
  }

  for (const [orgId, orgRows] of byOrg) {
    const [integration] = await db
      .select()
      .from(wakeboxStripeIntegrations)
      .where(
        and(
          eq(wakeboxStripeIntegrations.orgId, orgId),
          eq(wakeboxStripeIntegrations.enabled, true),
        ),
      )
      .limit(1);
    if (!integration) continue;

    const apiKey = await decrypt(
      integration.apiKeyCiphertext,
      integration.apiKeyIv,
      buildAad("wakeboxStripeIntegration", orgId, "apiKey"),
    );

    const outcomes = await deliverStripeMeterBatch({
      apiKey,
      deliveryMode: integration.deliveryMode,
      items: orgRows.map((r) => ({
        id: r.id,
        orgId: r.orgId,
        identifier: r.identifier,
        stripeCustomerId: r.stripeCustomerId,
        eventName: r.eventName,
        value: r.value,
        payload: r.payloadJson,
        eventTimestampSec: Math.floor(r.eventTimestamp.getTime() / 1000),
      })),
    });

    for (const outcome of outcomes) {
      if (outcome.ok) {
        await db
          .update(wakeboxStripeMeterOutbox)
          .set({ status: "delivered", deliveredAt: new Date(), lastError: null })
          .where(eq(wakeboxStripeMeterOutbox.id, outcome.id));
      } else {
        await db
          .update(wakeboxStripeMeterOutbox)
          .set({
            status: outcome.retryable ? "failed" : "dlq",
            lastError: outcome.error ?? "Delivery failed",
          })
          .where(eq(wakeboxStripeMeterOutbox.id, outcome.id));
        if (!outcome.retryable) {
          await env.ALERTS.send({
            orgId,
            agentId: null,
            ruleId: null,
            signal: "meter_failure",
            state: "firing",
            summary: `Stripe Billing Meter delivery moved to DLQ: ${outcome.error ?? "unknown error"}`,
            details: { outboxId: outcome.id },
          });
        }
      }
    }
  }
}

export async function handleAlertsQueueBatch(
  batch: MessageBatch<AlertQueueMessage>,
  _env: Env,
): Promise<void> {
  for (const msg of batch.messages) {
    const alert = msg.body;
    await db.insert(wakeboxAlertEvents).values({
      id: newId("wbae"),
      orgId: alert.orgId,
      agentId: alert.agentId,
      ruleId: alert.ruleId,
      signal: alert.signal,
      state: alert.state,
      summary: alert.summary,
      detailsJson: alert.details,
      resolvedAt: alert.state === "resolved" ? new Date() : null,
    });

    const channels = await db
      .select()
      .from(wakeboxAlertChannels)
      .where(
        and(eq(wakeboxAlertChannels.orgId, alert.orgId), eq(wakeboxAlertChannels.enabled, true)),
      );

    for (const ch of channels) {
      const rawCfg = await decrypt(
        ch.configCiphertext,
        ch.configIv,
        buildAad("wakeboxAlertChannel", ch.id, "config"),
      );
      const config = JSON.parse(rawCfg) as Record<string, unknown>;
      await dispatchAlertToChannel(alert, { id: ch.id, type: ch.type, config });
    }
  }
}
