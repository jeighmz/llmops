/** Service time the expected p95 curve uses before a run is measured. */
export const GENERATION_BUDGET_MS = 100;

export const MAX_PEOPLE = 1000;
export const DEFAULT_PEOPLE = 12;
export const SLOT_CHOICES = [25, 100, 200] as const;
export const DEFAULT_SLOTS = 100;
export const MAX_SLOTS = SLOT_CHOICES[SLOT_CHOICES.length - 1];

/** People counts a sweep measures for every slot width: idle, each full pool, and the top of the chart. */
export const SWEEP_PEOPLE = [1, ...SLOT_CHOICES, MAX_PEOPLE] as const;

/** Nearest sweep count. Ties stay on the lower count. */
export function nearestSweepPeople(value: number): (typeof SWEEP_PEOPLE)[number] {
  const target = Number.isFinite(value) ? value : SWEEP_PEOPLE[0];
  let best: (typeof SWEEP_PEOPLE)[number] = SWEEP_PEOPLE[0];
  for (const point of SWEEP_PEOPLE) {
    if (Math.abs(point - target) < Math.abs(best - target)) best = point;
  }
  return best;
}

/**
 * Latency of each job in a simultaneous burst.
 * `slots` workers, deterministic service time, jobs queued in order.
 * Job i finishes after (floor(i / slots) + 1) service times.
 */
export function burstLatencyMs(people: number, slots: number, serviceMs: number): number[] {
  const n = Math.max(0, Math.floor(people));
  const c = Math.max(1, Math.floor(slots));
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(serviceMs * (1 + Math.floor(i / c)));
  return out;
}

/** Nearest-rank percentile. `sorted` must be ascending and non-empty to be meaningful. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index] ?? 0;
}

export function summarize(values: readonly number[]): {
  p50: number;
  p95: number;
  mean: number;
  max: number;
} {
  if (values.length === 0) return { p50: 0, p95: 0, mean: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    mean,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

export function expectedP95(people: number, slots: number, serviceMs = GENERATION_BUDGET_MS): number {
  return percentile(burstLatencyMs(people, slots, serviceMs), 95);
}
