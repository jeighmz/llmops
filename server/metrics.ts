import { percentile } from "../shared/latency.ts";
import { pool } from "./pool.ts";
import { currentRun, type RunLog } from "./runLog.ts";

export type Sample = {
  totalMs: number;
  queueMs: number;
  generateMs: number;
  sqlMs: number;
  ok: boolean;
  cache: boolean;
  source: "desk" | "load";
};

const samples: Sample[] = [];
const MAX_SAMPLES = 400;

export const counters = {
  cacheHits: 0,
  cacheMisses: 0,
  errors: 0,
};

export function record(sample: Sample): void {
  samples.push(sample);
  if (samples.length > MAX_SAMPLES) samples.shift();
  if (!sample.ok) counters.errors += 1;
}

export function snapshot(): {
  pool: { size: number; inUse: number; waiting: number };
  cacheHits: number;
  cacheMisses: number;
  errors: number;
  sampleCount: number;
  p50Ms: number;
  p95Ms: number;
  run: RunLog;
} {
  const totals = samples.map((sample) => sample.totalMs).sort((a, b) => a - b);
  return {
    pool: pool.stats,
    cacheHits: counters.cacheHits,
    cacheMisses: counters.cacheMisses,
    errors: counters.errors,
    sampleCount: samples.length,
    p50Ms: percentile(totals, 50),
    p95Ms: percentile(totals, 95),
    run: currentRun(),
  };
}
