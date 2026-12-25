export function invoiceMoney(amount: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** Amounts in several currencies, biggest first: "£1,200.00 + €80.00". Empty for none. */
export function invoiceAmountsText(amounts: Record<string, number>, locale?: string): string {
  return Object.entries(amounts)
    .filter(([, v]) => v !== 0)
    .sort(([, a], [, b]) => Math.abs(b) - Math.abs(a))
    .map(([currency, amount]) => invoiceMoney(amount, currency, locale))
    .join(" + ");
}

/** The last complete calendar month: the period an invoice almost always covers. */
export function lastInvoiceMonth(now = new Date()): { from: string; to: string } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}
