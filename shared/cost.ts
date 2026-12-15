/** Standard text rates in USD per 1M tokens, for prompts under 272K tokens. */
const RATES: Array<{ id: string; input: number; output: number }> = [
  { id: "gpt-6.3-astra", input: 8, output: 40 },
  { id: "gpt-6.2-sol", input: 2, output: 10 },
  { id: "gpt-6.1-terra", input: 1, output: 5 },
  { id: "gpt-6-luna", input: 0.1, output: 0.5 },
];

/** Cheap models the desk can switch between. Both accept reasoning effort none. */
export const MODEL_CHOICES = ["gpt-6-luna", "gpt-6.1-terra"] as const;
export type ModelChoice = (typeof MODEL_CHOICES)[number];

export function isModelChoice(value: string): value is ModelChoice {
  return (MODEL_CHOICES as readonly string[]).includes(value);
}

/** Estimated USD for one call at Standard speed. Null when the model has no listed rate. */
export function callCostUsd(model: string, tokens: { input: number; output: number }): number | null {
  const rate = RATES.find((item) => model === item.id || model.startsWith(`${item.id}-`));
  if (!rate) return null;
  if (!Number.isFinite(tokens.input) || !Number.isFinite(tokens.output)) return null;
  if (tokens.input < 0 || tokens.output < 0) return null;
  return (tokens.input * rate.input + tokens.output * rate.output) / 1_000_000;
}

/** Sum of priced calls. Null when none of them have a listed rate. */
export function sumCallCostUsd(
  calls: ReadonlyArray<{ model?: string; tokens?: { input: number; output: number } }>,
): number | null {
  let total = 0;
  let priced = 0;
  for (const call of calls) {
    if (!call.model || !call.tokens) continue;
    const cost = callCostUsd(call.model, call.tokens);
    if (cost == null) continue;
    total += cost;
    priced += 1;
  }
  return priced === 0 ? null : total;
}
