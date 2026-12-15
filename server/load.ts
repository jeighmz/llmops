import { performance } from "node:perf_hooks";
import { GENERATION_BUDGET_MS, MAX_PEOPLE, MAX_SLOTS, summarize } from "../shared/latency.ts";
import { ask, type Timing } from "./ask.ts";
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
  sqlP50Ms: number;
  throughputPerSec: number;
  errors: number;
  run: RunLog;
};

let running = false;

function clampCount(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export async function runBurst(input: {
  people: number;
  slots: number;
  question: string;
  paceMs: number;
  sql?: string;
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
  if (running) throw httpError(429, "A measurement is already running.");

  running = true;
  pool.setSize(slots);
  beginRun({ people, slots, budgetMs: paceMs });
  const wallStart = performance.now();
  try {
    const results = await Promise.all(
      Array.from({ length: people }, (_, index) => runPerson(index + 1, question, paceMs, wallStart, statement)),
    );
    const wallMs = Math.round((performance.now() - wallStart) * 100) / 100;
    const ok = results.filter((entry) => entry.ok);
    const totals = summarize(ok.map((entry) => entry.totalMs));
    const queues = summarize(ok.map((entry) => entry.queueMs));
    const sql = summarize(ok.map((entry) => entry.sqlMs));
    const errors = results.filter((entry) => !entry.ok).length;
    return {
      people,
      slots,
      budgetMs: paceMs,
      wallMs,
      p50Ms: round(totals.p50),
      p95Ms: round(totals.p95),
      meanMs: round(totals.mean),
      queueP50Ms: round(queues.p50),
      sqlP50Ms: round(sql.p50),
      throughputPerSec: round(people / Math.max(wallMs / 1000, 0.001)),
      errors,
      run: currentRun(),
    };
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

async function runPerson(user: number, question: string, paceMs: number, origin: number, sql: string): Promise<TraceEntry> {
  try {
    const answer = await ask(question, { cache: false, paceMs, source: "load", sql });
    const entry: TraceEntry = {
      user,
      ok: true,
      queueMs: answer.timing.queueMs,
      generateMs: answer.timing.generateMs,
      sqlMs: answer.timing.sqlMs,
      totalMs: answer.timing.totalMs,
      rows: answer.rowCount,
      finishedMs: round(performance.now() - origin),
    };
    appendTrace(entry);
    return entry;
  } catch (error) {
    const timing = timingOf(error);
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
    };
    appendTrace(entry);
    return entry;
  }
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

function round(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function runLoad(people: number, slots: number, question: string, sql?: string): Promise<LoadReport> {
  return runBurst({ people, slots, question, paceMs: GENERATION_BUDGET_MS, sql });
}
