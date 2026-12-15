import { performance } from "node:perf_hooks";
import { GENERATION_BUDGET_MS, MAX_PEOPLE, MAX_SLOTS, SLOT_CHOICES, SWEEP_PEOPLE, summarize } from "../shared/latency.ts";
import { ask, forget, type Answer, type Timing } from "./ask.ts";
import { execute } from "./db.ts";
import { httpError } from "./http.ts";
import { compile } from "./planner.ts";
import { pool } from "./pool.ts";
import { appendTrace, beginRun, currentRun, type RunLog, type TraceEntry } from "./runLog.ts";
import { guardSql } from "./sqlGuard.ts";

export type LoadReport = {
  people: number;
  slots: number;
  budgetMs: number;
  wallMs: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
  queueP50Ms: number;
  generateP50Ms: number;
  sqlP50Ms: number;
  throughputPerSec: number;
  errors: number;
  modelCalls: number;
  serviceMs: number;
  run: RunLog;
};

export type SweepPoint = { people: number; slots: number; p95: number };

export type SweepReport = {
  paceMs: number;
  question: string;
  points: SweepPoint[];
};

let running = false;

function clampCount(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Test path. Replays compiler SQL or a provided statement and never calls the model. */
export async function runBurst(input: {
  people: number;
  slots: number;
  question: string;
  paceMs: number;
  sql?: string;
  cache?: boolean;
}): Promise<LoadReport> {
  const people = clampCount(input.people, 1, MAX_PEOPLE);
  const slots = clampCount(input.slots, 1, MAX_SLOTS);
  const paceMs = clampCount(input.paceMs, 0, 500);
  const question = input.question.trim();
  if (!question) throw httpError(400, "Ask a question first.");
  const statement = statementFor(question, input.sql);
  try {
    execute(statement);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The query could not run.";
    throw httpError(422, message);
  }
  if (input.cache) forget(question);
  return measure(people, slots, paceMs, () =>
    ask(question, { cache: input.cache === true, paceMs, source: "load", sql: statement }),
  );
}

/** Each person calls the model while holding a slot. With cache, one person calls and the rest reuse it. */
export function runLoad(
  people: number,
  slots: number,
  question: string,
  options: { cache?: boolean; model?: string } = {},
): Promise<LoadReport> {
  const count = clampCount(people, 1, MAX_PEOPLE);
  const width = clampCount(slots, 1, MAX_SLOTS);
  const text = question.trim();
  if (!text) throw httpError(400, "Ask a question first.");
  if (text.length > 400) throw httpError(400, "Keep the question under 400 characters.");
  if (options.cache) forget(text, options.model ?? "default");
  return measure(count, width, 0, () =>
    ask(text, { cache: options.cache === true, paceMs: 0, source: "load", callModel: true, model: options.model }),
  );
}

/** Paced compiler bursts for every slot width. No model calls. */
export async function runSweep(question: string, paceMs = GENERATION_BUDGET_MS): Promise<SweepReport> {
  const text = question.trim();
  if (!text) throw httpError(400, "Ask a question first.");
  if (text.length > 400) throw httpError(400, "Keep the question under 400 characters.");
  const pace = clampCount(paceMs, 0, 500);
  const points: SweepPoint[] = [];
  for (const slots of SLOT_CHOICES) {
    for (const people of SWEEP_PEOPLE) {
      const report = await runBurst({ people, slots, question: text, paceMs: pace });
      points.push({ people: report.people, slots: report.slots, p95: report.p95Ms });
    }
  }
  beginRun({ people: 0, slots: 0, budgetMs: 0 });
  return { paceMs: pace, question: text, points };
}

async function measure(people: number, slots: number, budgetMs: number, call: () => Promise<Answer>): Promise<LoadReport> {
  if (running) throw httpError(429, "A measurement is already running.");

  running = true;
  pool.setSize(slots);
  beginRun({ people, slots, budgetMs });
  const wallStart = performance.now();
  try {
    const results = await Promise.all(
      Array.from({ length: people }, (_, index) => tracePerson(index + 1, wallStart, call)),
    );
    return reportOf(people, slots, budgetMs, wallStart, results);
  } finally {
    running = false;
  }
}

function statementFor(question: string, provided?: string): string {
  if (provided?.trim()) {
    try {
      return guardSql(provided);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The query could not run.";
      throw httpError(422, message);
    }
  }
  const plan = compile(question);
  if (!plan.ok) throw httpError(422, plan.message);
  return guardSql(plan.sql.replace(/\n{2,}/g, "\n"));
}

async function tracePerson(user: number, origin: number, call: () => Promise<Answer>): Promise<TraceEntry> {
  try {
    const answer = await call();
    const entry: TraceEntry = {
      user,
      ok: true,
      queueMs: answer.timing.queueMs,
      generateMs: answer.timing.generateMs,
      sqlMs: answer.timing.sqlMs,
      totalMs: answer.timing.totalMs,
      rows: answer.rowCount,
      finishedMs: round(performance.now() - origin),
      ...(answer.cache ? { cache: true } : {}),
      ...(answer.model && answer.tokens ? { model: answer.model, tokens: answer.tokens } : {}),
    };
    appendTrace(entry);
    return entry;
  } catch (error) {
    const timing = timingOf(error);
    const usage = usageOf(error);
    const entry: TraceEntry = {
      user,
      ok: false,
      queueMs: timing.queueMs,
      generateMs: timing.generateMs,
      sqlMs: timing.sqlMs,
      totalMs: timing.totalMs,
      rows: 0,
      finishedMs: round(performance.now() - origin),
      error: error instanceof Error ? error.message : "The query failed.",
      ...(usage ? { model: usage.model, tokens: usage.tokens } : {}),
    };
    appendTrace(entry);
    return entry;
  }
}

function reportOf(people: number, slots: number, budgetMs: number, wallStart: number, results: TraceEntry[]): LoadReport {
  const wallMs = round(performance.now() - wallStart);
  const ok = results.filter((entry) => entry.ok);
  const totals = summarize(ok.map((entry) => entry.totalMs));
  const queues = summarize(ok.map((entry) => entry.queueMs));
  const generates = summarize(ok.map((entry) => entry.generateMs));
  const sql = summarize(ok.map((entry) => entry.sqlMs));
  const errors = results.filter((entry) => !entry.ok).length;
  const modeled = results.filter((entry) => entry.ok && entry.tokens && entry.generateMs >= 1);
  const service = summarize(modeled.map((entry) => entry.generateMs));
  return {
    people,
    slots,
    budgetMs,
    wallMs,
    p50Ms: round(totals.p50),
    p95Ms: round(totals.p95),
    meanMs: round(totals.mean),
    queueP50Ms: round(queues.p50),
    generateP50Ms: round(generates.p50),
    sqlP50Ms: round(sql.p50),
    throughputPerSec: round(people / Math.max(wallMs / 1000, 0.001)),
    errors,
    modelCalls: results.filter((entry) => entry.tokens).length,
    serviceMs: modeled.length ? round(service.p50) : 0,
    run: currentRun(),
  };
}

function timingOf(error: unknown): Timing {
  if (typeof error === "object" && error && "timing" in error) {
    const timing = error.timing;
    if (timing && typeof timing === "object") {
      const value = timing as Partial<Timing>;
      return {
        totalMs: typeof value.totalMs === "number" ? value.totalMs : 0,
        queueMs: typeof value.queueMs === "number" ? value.queueMs : 0,
        generateMs: typeof value.generateMs === "number" ? value.generateMs : 0,
        sqlMs: typeof value.sqlMs === "number" ? value.sqlMs : 0,
      };
    }
  }
  return { totalMs: 0, queueMs: 0, generateMs: 0, sqlMs: 0 };
}

function usageOf(error: unknown): { model: string; tokens: { input: number; output: number } } | undefined {
  if (typeof error !== "object" || !error || !("model" in error) || !("tokens" in error)) return undefined;
  const model = error.model;
  const tokens = error.tokens;
  if (typeof model !== "string" || typeof tokens !== "object" || !tokens) return undefined;
  if (!("input" in tokens) || !("output" in tokens)) return undefined;
  if (typeof tokens.input !== "number" || typeof tokens.output !== "number") return undefined;
  return { model, tokens: { input: tokens.input, output: tokens.output } };
}

function round(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}
