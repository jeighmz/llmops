export type TraceEntry = {
  user: number;
  ok: boolean;
  queueMs: number;
  generateMs: number;
  sqlMs: number;
  totalMs: number;
  rows: number;
  finishedMs: number;
  error?: string;
  model?: string;
  tokens?: { input: number; output: number };
  cache?: boolean;
};

export type RunLog = {
  id: number;
  people: number;
  slots: number;
  budgetMs: number;
  entries: TraceEntry[];
};

let id = 0;
let people = 0;
let slots = 0;
let budgetMs = 0;
let entries: TraceEntry[] = [];

/** Drop the previous calculation's trace before the next one starts. */
export function beginRun(next: { people: number; slots: number; budgetMs: number }): number {
  id += 1;
  people = next.people;
  slots = next.slots;
  budgetMs = next.budgetMs;
  entries = [];
  return id;
}

export function appendTrace(entry: TraceEntry): void {
  entries.push(entry);
}

export function currentRun(): RunLog {
  return {
    id,
    people,
    slots,
    budgetMs,
    entries: entries.slice(),
  };
}
