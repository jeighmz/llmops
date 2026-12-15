import OpenAI from "openai";
import { SCHEMA_DOC } from "./db.ts";

const PROVIDERS_URL = "https://api.netlify.com/api/v1/ai-gateway/providers/detailed";

type ProviderModel = { pricing?: { input?: number } };

let cachedModel: { id: string; at: number } | null = null;

export function gatewayConfigured(): boolean {
  return Boolean(process.env.OPENAI_BASE_URL);
}

async function chooseModel(): Promise<string | null> {
  if (cachedModel && Date.now() - cachedModel.at < 10 * 60_000) return cachedModel.id;
  const response = await fetch(PROVIDERS_URL);
  if (!response.ok) return null;
  const body = (await response.json()) as {
    providers?: { openai?: { models?: Record<string, ProviderModel> } };
  };
  const models = body.providers?.openai?.models ?? {};
  let best: { id: string; price: number } | null = null;
  for (const [id, meta] of Object.entries(models)) {
    if (/image|codex/i.test(id)) continue;
    const price = meta.pricing?.input;
    if (typeof price !== "number") continue;
    if (!best || price < best.price || (price === best.price && id.length < best.id.length)) {
      best = { id, price };
    }
  }
  if (!best) return null;
  cachedModel = { id: best.id, at: Date.now() };
  return best.id;
}

function sqlFromText(text: string): string {
  const fenced = text.match(/```(?:sql)?\s*([\s\S]*?)```/i);
  return (fenced?.[1] ?? text).trim();
}

export async function writeSql(question: string): Promise<{ sql: string; model: string; tokens: { input: number; output: number } } | null> {
  if (!gatewayConfigured()) return null;
  const model = await chooseModel();
  if (!model) return null;
  const client = new OpenAI();
  const response = await client.responses.create(
    {
      model,
      instructions:
        "Write one SQLite SELECT for the schema. Reply with SQL only. No markdown, no comments, no writes.",
      input: `${SCHEMA_DOC}\n\nQuestion: ${question}`,
    },
    { signal: AbortSignal.timeout(15_000) },
  );
  const text = response.output_text?.trim();
  if (!text) return null;
  return {
    sql: sqlFromText(text),
    model: response.model ?? model,
    tokens: {
      input: response.usage?.input_tokens ?? 0,
      output: response.usage?.output_tokens ?? 0,
    },
  };
}
