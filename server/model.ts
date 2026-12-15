import OpenAI from "openai";
import { SCHEMA_DOC } from "./db.ts";

const DEFAULT_MODEL = "gpt-6-luna";

/** Model id used for text-to-SQL, or null when no API key is set. */
export function activeModel(): string | null {
  if (!process.env.OPENAI_API_KEY) return null;
  return process.env.OPENAI_MODEL?.trim() || DEFAULT_MODEL;
}

function sqlFromText(text: string): string {
  const fenced = text.match(/```(?:sql)?\s*([\s\S]*?)```/i);
  return (fenced?.[1] ?? text).trim();
}

/** Model id for this call. A requested id wins over `OPENAI_MODEL`. Null when no API key is set. */
export function resolveModel(requested?: string): string | null {
  if (!process.env.OPENAI_API_KEY) return null;
  const chosen = requested?.trim();
  if (chosen) return chosen;
  return activeModel();
}

export async function writeSql(
  question: string,
  model: string | null = activeModel(),
): Promise<{ sql: string; model: string; tokens: { input: number; output: number } } | null> {
  if (!model) return null;
  const client = new OpenAI();
  const response = await client.responses.create(
    {
      model,
      reasoning: { effort: "none" },
      instructions:
        "Write one SQLite SELECT for the schema. Reply with SQL only. No markdown, no comments, no writes. Select the noun the question names and the value it asks for.",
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
