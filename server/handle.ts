import { MODEL_CHOICES, isModelChoice } from "../shared/cost.ts";
import { GENERATION_BUDGET_MS } from "../shared/latency.ts";
import type { Timing } from "./ask.ts";
import { ask } from "./ask.ts";
import { gradeExample } from "./grade.ts";
import { httpError, statusOf } from "./http.ts";
import { runLoad, runSweep } from "./load.ts";
import { snapshot } from "./metrics.ts";
import { activeModel } from "./model.ts";

const hits = new Map<string, number[]>();

function allow(bucket: string, ip: string, max: number, windowMs: number): boolean {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

function json(body: unknown, status = 200, timing?: Timing): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  if (timing) {
    headers.set(
      "server-timing",
      `queue;dur=${timing.queueMs}, generate;dur=${timing.generateMs}, sql;dur=${timing.sqlMs}, total;dur=${timing.totalMs}`,
    );
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function chosenModel(value: unknown): string | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string" || !isModelChoice(value.trim())) {
    throw httpError(400, `Choose ${MODEL_CHOICES.join(" or ")}.`);
  }
  return value.trim();
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw httpError(400, "Expected a JSON object.");
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (statusOf(error) !== 500) throw error;
    throw httpError(400, "The request body is not valid JSON.");
  }
}

export async function handle(req: Request, ip = "local"): Promise<Response> {
  const url = new URL(req.url);
  try {
    if (req.method === "GET" && url.pathname === "/api/health") {
      const metrics = snapshot();
      return json({
        ok: true,
        model: activeModel(),
        budgetMs: GENERATION_BUDGET_MS,
        pool: metrics.pool,
      });
    }

    if (req.method === "GET" && url.pathname === "/api/metrics") {
      return json(snapshot());
    }

    if (req.method === "POST" && url.pathname === "/api/query") {
      if (!allow("query", ip, 120, 60_000)) throw httpError(429, "Too many questions. Wait a moment.");
      const body = await readJson(req);
      const model = chosenModel(body.model);
      const result = await ask(String(body.question ?? ""), { cache: false, paceMs: 0, source: "desk", model });
      const grade = gradeExample(result.question, result.rows);
      return json(grade ? { ...result, grade } : result, 200, result.timing);
    }

    if (req.method === "POST" && url.pathname === "/api/load") {
      if (!allow("load", ip, 120, 60_000)) throw httpError(429, "Too many measurements. Wait a moment.");
      const body = await readJson(req);
      const model = chosenModel(body.model);
      const report = await runLoad(Number(body.people), Number(body.slots), String(body.question ?? ""), {
        cache: body.cache === true,
        model,
      });
      return json(report, 200, {
        totalMs: report.wallMs,
        queueMs: report.queueP50Ms,
        generateMs: report.generateP50Ms,
        sqlMs: report.sqlP50Ms,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/sweep") {
      if (!allow("load", ip, 120, 60_000)) throw httpError(429, "Too many measurements. Wait a moment.");
      const body = await readJson(req);
      const pace = body.paceMs == null ? GENERATION_BUDGET_MS : Number(body.paceMs);
      const report = await runSweep(String(body.question ?? ""), pace);
      return json(report);
    }

    return json({ error: "Not found." }, 404);
  } catch (error) {
    const status = statusOf(error);
    if (status >= 500) console.error(error);
    const message = status >= 500 || !(error instanceof Error) ? "The request failed." : error.message;
    return json({ error: message }, status);
  }
}
