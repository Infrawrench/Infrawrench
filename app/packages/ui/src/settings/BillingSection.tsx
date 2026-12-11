import { useState, useEffect } from "react";
import { useGT } from "gt-react";
import type { BillingStatus, CapacitySlot } from "../api-types.js";
import { startProCheckout } from "./checkout.js";
import { usePlanFeatureLines } from "./plan-features.js";
import { useSettingsHost } from "./host.js";
import { OpenSourcePlanCard } from "./OpenSourcePlanCard.js";

/**
 * Largest quantity one purchase accepts. Mirrors `MAX_SLOTS_PER_PURCHASE` in
 * `web/src/http/domains/billing/operations.ts`, which is the enforcing copy: this one only
 * keeps the input from offering a quantity the server would reject.
 */
const MAX_SLOTS_PER_PURCHASE = 25;

/** "24 months" reads worse than "2 years" for the terms we actually sell. */
function formatTerm(months: number, gt: ReturnType<typeof useGT>): string {
  if (months % 12 !== 0) return gt("{months} months", { months });
  const years = months / 12;
  return gt("{years} year{plural}", { years, plural: years !== 1 ? "s" : "" });
}

/** Whether a purchase still grants seats: not refunded, not past its term. */
function slotIsLive(slot: CapacitySlot): boolean {
  return slot.status === "active" && new Date(slot.expiresAt).getTime() > Date.now();
}

function slotLabel(slot: CapacitySlot, gt: ReturnType<typeof useGT>): string {
  if (slot.status === "refunded") return gt("Refunded");
  return slotIsLive(slot) ? gt("Active") : gt("Expired");
}

export function BillingSection() {
  const gt = useGT();
  const { orgId, api, openExternal, readCheckoutMeasurement } = useSettingsHost();
  const [status, setStatus] = useState<BillingStatus | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slotQuantity, setSlotQuantity] = useState(1);
  const planLines = usePlanFeatureLines();

  const reload = () => {
    api.get<BillingStatus>(`/api/org/${orgId}/billing/status`).then(setStatus);
  };

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleUpgrade() {
    setLoading(true);
    setError(null);
    try {
      await startProCheckout({
        orgId,
        post: (path, body) => api.post(path, body),
        openExternal,
        readCheckoutMeasurement,
      });
      setLoading(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Failed to start checkout"));
      setLoading(false);
    }
  }

  async function handleManage() {
    setLoading(true);
    setError(null);
    try {
      const { url } = await api.post<{ url: string }>(`/api/org/${orgId}/billing/portal`);
      openExternal(url, { sameTab: true });
      setLoading(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Failed to open billing portal"));
      setLoading(false);
    }
  }

  async function handleBuyCapacity() {
    setLoading(true);
    setError(null);
    try {
      const measurement = readCheckoutMeasurement?.();
      const { url } = await api.post<{ url: string }>(
        `/api/org/${orgId}/billing/capacity/checkout`,
        { quantity: slotQuantity, ...(measurement ? { measurement } : {}) },
      );
      openExternal(url, { sameTab: true });
      setLoading(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Failed to start checkout"));
      setLoading(false);
    }
  }

  if (status === undefined) {
    return <p className="text-sm text-on-surface-faint">{gt("Loading…")}</p>;
  }

  const sub = status.subscription;
  const complimentary = status.complimentary;
  const openSource = status.openSource ?? null;
  const capacity = status.capacity;
  const prepaidSeats = capacity.seats;
  const isActive = sub?.status === "active";
  const isTrial = sub?.status === "trialing";
  const subscriptionPaid = !!sub && (isActive || isTrial || sub.status === "past_due");
  // Prepaid capacity is a paid plan on its own: an org can hold slots with no
  // subscription at all, and calling that "Free" would contradict both the
  // server's entitlement check and the invoice the org is holding.
  const isFree = !complimentary && !subscriptionPaid && prepaidSeats === 0;
  const monthlySeats = subscriptionPaid ? (sub?.seatCount ?? 0) : 0;
  const totalSeats = monthlySeats + prepaidSeats;

  const seatSummary = [
    monthlySeats > 0
      ? gt("{count} monthly seat{plural} at $50 each", {
          count: monthlySeats,
          plural: monthlySeats !== 1 ? "s" : "",
        })
      : null,
    prepaidSeats > 0
      ? gt("{count} prepaid seat{plural}", {
          count: prepaidSeats,
          plural: prepaidSeats !== 1 ? "s" : "",
        })
      : null,
  ]
    .filter(Boolean)
    .join(" + ");

  return (
    <div>
      <h1 className="text-xl font-semibold mb-6">{gt("Billing")}</h1>

      <div className="border border-border rounded-xl p-5 mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-sm font-medium text-on-surface-secondary">
              {openSource
                ? gt("Open Source Plan")
                : complimentary
                  ? gt("Complimentary Plan")
                  : isFree
                    ? gt("Free Plan")
                    : gt("Pro Plan")}
            </h2>
            <p className="text-xs text-on-surface-muted mt-1">
              {openSource
                ? gt("All Pro features included through {org}. This organization is never billed", {
                    org: openSource.githubLogin,
                  })
                : complimentary
                  ? gt("All Pro features included. This organization is never billed")
                  : isFree
                    ? gt("1 user, 3 accounts, no audit trail")
                    : gt("{count} seat{plural}: {summary}", {
                        count: totalSeats,
                        plural: totalSeats !== 1 ? "s" : "",
                        summary: seatSummary,
                      })}
            </p>
          </div>
          <span
            className={`text-xs font-medium px-2 py-1 rounded-md ${
              complimentary
                ? "bg-purple-500/10 text-notice"
                : isTrial
                  ? "bg-accent/10 text-info"
                  : isActive || (!subscriptionPaid && prepaidSeats > 0)
                    ? "bg-green-500/10 text-success"
                    : sub?.status === "past_due"
                      ? "bg-yellow-500/10 text-warning"
                      : "bg-surface-overlay text-on-surface-tertiary"
            }`}
          >
            {openSource
              ? gt("Open source")
              : complimentary
                ? gt("Complimentary")
                : isActive
                  ? gt("Active")
                  : isTrial
                    ? gt("Trial")
                    : sub?.status === "past_due"
                      ? gt("Past due")
                      : prepaidSeats > 0
                        ? gt("Prepaid")
                        : gt("Free")}
          </span>
        </div>

        {!complimentary && sub?.currentPeriodEnd && subscriptionPaid && (
          <p className="text-xs text-on-surface-muted">
            {isTrial
              ? gt("Trial ends: {date}", {
                  date: new Date(sub.currentPeriodEnd).toLocaleDateString(),
                })
              : gt("Current period ends: {date}", {
                  date: new Date(sub.currentPeriodEnd).toLocaleDateString(),
                })}
          </p>
        )}
      </div>

      {error && <p className="text-sm text-danger mb-3">{error}</p>}

      {/* An organization that earns the open source plan while paying keeps
          its subscription until it cancels it: say so, and keep the way there. */}
      {complimentary && subscriptionPaid && (
        <div className="flex items-center gap-3 mb-3">
          <p className="text-xs text-on-surface-muted">
            {gt("The monthly subscription is still active. Cancel it to stop paying for seats.")}
          </p>
          <button
            type="button"
            onClick={() => void handleManage()}
            disabled={loading}
            className="px-3 py-1.5 text-xs font-medium border border-border-strong text-on-surface-secondary hover:text-on-surface rounded-lg transition-colors"
          >
            {loading ? gt("Redirecting...") : gt("Manage subscription")}
          </button>
        </div>
      )}

      {!complimentary && (
        <div>
          <div className="flex gap-3">
            {!subscriptionPaid && (
              <button
                type="button"
                onClick={() => void handleUpgrade()}
                disabled={loading}
                className="px-4 py-2 text-sm font-medium bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent rounded-lg transition-colors"
              >
                {loading
                  ? gt("Redirecting...")
                  : isFree
                    ? gt("Upgrade to Pro - $50/seat/month")
                    : gt("Add monthly seats - $50/seat/month")}
              </button>
            )}
            {/* The portal is only offered once there is something in it. */}
            {(subscriptionPaid || prepaidSeats > 0) && (
              <button
                type="button"
                onClick={() => void handleManage()}
                disabled={loading}
                className="px-4 py-2 text-sm font-medium border border-border-strong text-on-surface-secondary hover:text-on-surface hover:border-border-strong rounded-lg transition-colors"
              >
                {loading
                  ? gt("Redirecting...")
                  : subscriptionPaid
                    ? gt("Manage subscription")
                    : gt("Invoices & payment methods")}
              </button>
            )}
          </div>
          {!subscriptionPaid && !sub && (
            <p className="text-xs text-on-surface-muted mt-2">
              {gt("Includes a 1-month free trial. Cancel any time before it ends.")}
            </p>
          )}
        </div>
      )}

      {!complimentary && (capacity.purchasable || capacity.slots.length > 0) && (
        <div className="mt-8 border border-border rounded-xl p-5">
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-sm font-medium text-on-surface-secondary">
              {gt("Prepaid capacity")}
            </h3>
            <span className="text-xs text-on-surface-muted">
              {gt("{count} seat{plural} active", {
                count: prepaidSeats,
                plural: prepaidSeats !== 1 ? "s" : "",
              })}
            </span>
          </div>
          <p className="text-xs text-on-surface-muted mb-4">
            {gt(
              "A capacity slot is one seat prepaid for {term} at ${price}, with no monthly charge. Slots add to your monthly seats and expire at the end of their term.",
              { term: formatTerm(capacity.termMonths, gt), price: capacity.priceUsd },
            )}
          </p>

          {capacity.purchasable && (
            <div className="flex items-end gap-3 mb-5">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-on-surface-muted">{gt("Slots")}</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_SLOTS_PER_PURCHASE}
                  value={slotQuantity}
                  onChange={(e) =>
                    setSlotQuantity(
                      Math.min(
                        MAX_SLOTS_PER_PURCHASE,
                        Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                      ),
                    )
                  }
                  className="w-20 px-2 py-1.5 text-sm bg-surface-overlay border border-border rounded-lg text-on-surface"
                />
              </label>
              <button
                type="button"
                onClick={() => void handleBuyCapacity()}
                disabled={loading}
                className="px-4 py-2 text-sm font-medium bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent rounded-lg transition-colors"
              >
                {loading
                  ? gt("Redirecting...")
                  : gt("Buy for ${price} ({term})", {
                      price: capacity.priceUsd * slotQuantity,
                      term: formatTerm(capacity.termMonths, gt),
                    })}
              </button>
            </div>
          )}

          {capacity.slots.length > 0 && (
            <ul className="divide-y divide-border border-t border-border">
              {capacity.slots.map((slot) => (
                <li key={slot.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div>
                    <span className="text-on-surface-secondary">
                      {gt("{count} seat{plural}", {
                        count: slot.quantity,
                        plural: slot.quantity !== 1 ? "s" : "",
                      })}
                    </span>
                    <span className="text-xs text-on-surface-muted ml-2">
                      {gt("bought {date}", {
                        date: new Date(slot.startsAt).toLocaleDateString(),
                      })}
                      {slot.amountPaidCents != null &&
                        gt(" for ${amount}", {
                          amount: (slot.amountPaidCents / 100).toFixed(2),
                        })}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-on-surface-muted">
                      {slotIsLive(slot)
                        ? gt("expires {date}", {
                            date: new Date(slot.expiresAt).toLocaleDateString(),
                          })
                        : gt("expired {date}", {
                            date: new Date(slot.expiresAt).toLocaleDateString(),
                          })}
                    </span>
                    <span
                      className={`text-xs font-medium px-2 py-1 rounded-md ${
                        slotIsLive(slot)
                          ? "bg-green-500/10 text-success"
                          : "bg-surface-overlay text-on-surface-tertiary"
                      }`}
                    >
                      {slotLabel(slot, gt)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(!complimentary || openSource) && <OpenSourcePlanCard onGranted={reload} />}

      {isFree && (
        <div className="mt-8 border border-border rounded-xl p-5">
          <h3 className="text-sm font-medium text-on-surface-secondary mb-3">
            {gt("Pro plan includes:")}
          </h3>
          <ul className="space-y-2 text-sm text-on-surface-tertiary">
            <li>{gt("Unlimited team members")}</li>
            <li>{gt("Unlimited cloud accounts")}</li>
            <li>{gt("Full audit trail")}</li>
            <li>{gt("API key management")}</li>
            <li>{gt("Desktop cloud sync")}</li>
            <li>{gt("Team management & invitations")}</li>
            {planLines.pro.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
