import type { Timing } from "./ask.ts";
import { ask } from "./ask.ts";
import { activeModel } from "./model.ts";
import { GENERATION_BUDGET_MS } from "../shared/latency.ts";
import { httpError, statusOf } from "./http.ts";
import { runLoad } from "./load.ts";
import { snapshot } from "./metrics.ts";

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
      const result = await ask(String(body.question ?? ""), { cache: false, paceMs: 0, source: "desk" });
      return json(result, 200, result.timing);
    }

    if (req.method === "POST" && url.pathname === "/api/load") {
      if (!allow("load", ip, 120, 60_000)) throw httpError(429, "Too many measurements. Wait a moment.");
      const body = await readJson(req);
      const sql = typeof body.sql === "string" ? body.sql : undefined;
      const report = await runLoad(Number(body.people), Number(body.slots), String(body.question ?? ""), sql);
      return json(report, 200, {
        totalMs: report.wallMs,
        queueMs: report.queueP50Ms,
        generateMs: report.budgetMs,
        sqlMs: report.sqlP50Ms,
      });
    }

    return json({ error: "Not found." }, 404);
  } catch (error) {
    const status = statusOf(error);
    if (status >= 500) console.error(error);
    const message = status >= 500 || !(error instanceof Error) ? "The request failed." : error.message;
    return json({ error: message }, status);
  }
}
