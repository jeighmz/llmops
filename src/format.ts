export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms).toLocaleString("en-US")} ms`;
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value >= 10 ? Math.round(value).toLocaleString("en-US") : (Math.round(value * 10) / 10).toLocaleString("en-US");
}
