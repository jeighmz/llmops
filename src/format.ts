export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms).toLocaleString("en-US")} ms`;
}

export function formatUsd(dollars: number): string {
  if (!Number.isFinite(dollars) || dollars < 0) return "—";
  if (dollars >= 0.01) {
    return dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });
  }
  if (dollars === 0) return "$0.00";
  const digits = Math.min(6, Math.max(2, Math.ceil(-Math.log10(dollars)) + 1));
  return `$${dollars.toFixed(digits)}`;
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value >= 10 ? Math.round(value).toLocaleString("en-US") : (Math.round(value * 10) / 10).toLocaleString("en-US");
}
