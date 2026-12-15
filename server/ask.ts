import { performance } from "node:perf_hooks";
import { execute } from "./db.ts";
import { httpError, statusOf } from "./http.ts";
import { counters, record } from "./metrics.ts";
import { resolveModel, writeSql } from "./model.ts";
import { compile } from "./planner.ts";
import { pool } from "./pool.ts";
import { guardSql } from "./sqlGuard.ts";

export type Timing = {
  totalMs: number;
  queueMs: number;
  generateMs: number;
  sqlMs: number;
};

export type Answer = {
  question: string;
  sql: string;
  intent: string;
  planner: "compiler" | "model" | "cache";
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  cache: boolean;
  model?: string;
  tokens?: { input: number; output: number };
  timing: Timing;
};

type Cached = Omit<Answer, "question" | "cache" | "timing" | "planner"> & { planner: "compiler" | "model" };

type AskOptions = {
  cache: boolean;
  paceMs: number;
  source: "desk" | "load";
  sql?: string;
  callModel?: boolean;
  model?: string;
};

const cache = new Map<string, Cached>();
const flights = new Map<string, Promise<Answer>>();
const CACHE_MAX = 100;

function normalize(question: string): string {
  return question.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Compiler answers share a key. Model answers are keyed by the requested model id. */
function cacheKey(question: string, model?: string): string {
  return `${model ?? "compiler"}:${normalize(question)}`;
}

function kindOf(options: AskOptions): string | undefined {
  if (options.callModel || options.source === "desk") return options.model ?? "default";
  return undefined;
}

export function forget(question: string, model?: string): void {
  cache.delete(cacheKey(question.trim(), model));
}

function elapsed(start: number, end: number): number {
  return Math.round((end - start) * 100) / 100;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function remember(key: string, value: Cached): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

function asStored(answer: Answer): Cached {
  return {
    sql: answer.sql,
    intent: answer.intent,
    planner: answer.planner === "cache" ? "model" : answer.planner,
    columns: answer.columns,
    rows: answer.rows,
    rowCount: answer.rowCount,
    model: answer.model,
    tokens: answer.tokens,
  };
}

function fromCache(hit: Cached, question: string, source: AskOptions["source"]): Answer {
  counters.cacheHits += 1;
  const timing = { totalMs: 0.1, queueMs: 0, generateMs: 0, sqlMs: 0 };
  record({ ...timing, ok: true, cache: true, source });
  return {
    question,
    sql: hit.sql,
    intent: hit.intent,
    planner: "cache",
    columns: hit.columns,
    rows: hit.rows,
    rowCount: hit.rowCount,
    cache: true,
    timing,
  };
}

/** One guarded SELECT from the model. No compiler fallback. */
async function modelSql(
  question: string,
  model: string | null,
): Promise<{ sql: string; model: string; tokens: { input: number; output: number } }> {
  let modeled: Awaited<ReturnType<typeof writeSql>> = null;
  try {
    modeled = await writeSql(question, model);
  } catch {
    throw httpError(422, "The model did not answer.");
  }
  if (!modeled) throw httpError(422, "The model did not answer.");
  try {
    return { sql: guardSql(modeled.sql), model: modeled.model, tokens: modeled.tokens };
  } catch {
    const error = httpError(422, "The model did not produce a SELECT the desk can run.");
    Object.assign(error, { model: modeled.model, tokens: modeled.tokens });
    throw error;
  }
}

async function produce(text: string, options: AskOptions, key: string): Promise<Answer> {
  const started = performance.now();
  await pool.acquire();
  const acquired = performance.now();
  let generateDone = acquired;
  let sqlStarted = false;
  let model: string | undefined;
  let tokens: { input: number; output: number } | undefined;
  try {
    let sql: string;
    let intent: string;
    let planner: "compiler" | "model" = "compiler";

    if (options.source === "desk" || options.callModel) {
      const written = await modelSql(text, resolveModel(options.model));
      generateDone = performance.now();
      sql = written.sql;
      intent = "written by the model";
      planner = "model";
      model = written.model;
      tokens = written.tokens;
    } else if (options.sql) {
      sql = guardSql(options.sql);
      intent = "the statement on the desk";
      if (options.paceMs > 0) await sleep(options.paceMs);
      generateDone = performance.now();
    } else {
      const compiled = compile(text);
      if (!compiled.ok) throw httpError(422, compiled.message);
      sql = guardSql(compiled.sql.replace(/\n{2,}/g, "\n"));
      intent = compiled.intent;
      if (options.paceMs > 0) await sleep(options.paceMs);
      generateDone = performance.now();
    }

    let rows: Record<string, unknown>[];
    sqlStarted = true;
    try {
      rows = execute(sql);
    } catch {
      throw httpError(422, "The query could not run against the harbor tables.");
    }
    const finished = performance.now();
    const timing = {
      totalMs: elapsed(started, finished),
      queueMs: elapsed(started, acquired),
      generateMs: elapsed(acquired, generateDone),
      sqlMs: elapsed(generateDone, finished),
    };
    const columns = rows[0] ? Object.keys(rows[0]) : [];
    const stored: Cached = { sql, intent, planner, columns, rows, rowCount: rows.length, model, tokens };
    if (options.cache) remember(key, stored);
    record({ ...timing, ok: true, cache: false, source: options.source });
    return { ...stored, question: text, cache: false, timing };
  } catch (error) {
    const finished = performance.now();
    const timing = {
      totalMs: elapsed(started, finished),
      queueMs: elapsed(started, acquired),
      generateMs: elapsed(acquired, sqlStarted ? generateDone : finished),
      sqlMs: sqlStarted ? elapsed(generateDone, finished) : 0,
    };
    record({ ...timing, ok: false, cache: false, source: options.source });
    if (error instanceof Error) {
      const billed = error as Error & { model?: string; tokens?: { input: number; output: number } };
      Object.assign(error, { timing });
      if (model && tokens) {
        billed.model = model;
        billed.tokens = tokens;
      }
    }
    throw error;
  } finally {
    pool.release();
  }
}

export async function ask(question: string, options: AskOptions): Promise<Answer> {
  const text = question.trim();
  if (!text) throw httpError(400, "Ask a question first.");
  if (text.length > 400) throw httpError(400, "Keep the question under 400 characters.");

  const key = cacheKey(text, kindOf(options));
  if (!options.cache) return produce(text, options, key);

  const hit = cache.get(key);
  if (hit) return fromCache(hit, text, options.source);

  const existing = flights.get(key);
  if (existing) {
    try {
      const shared = await existing;
      return fromCache(asStored(shared), text, options.source);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The query failed.";
      throw httpError(statusOf(error), message);
    }
  }

  // Set the flight before the first await so the rest of this burst joins it.
  counters.cacheMisses += 1;
  const flight = produce(text, options, key);
  flights.set(key, flight);
  try {
    return await flight;
  } finally {
    if (flights.get(key) === flight) flights.delete(key);
  }
}
