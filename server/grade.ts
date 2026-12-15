import { EXAMPLES } from "../shared/examples.ts";
import { execute } from "./db.ts";
import { compile } from "./planner.ts";
import { guardSql } from "./sqlGuard.ts";

function cell(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.round(value * 10) / 10);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) return String(Math.round(Number(trimmed) * 10) / 10);
    return trimmed.toLowerCase();
  }
  if (value == null) return "";
  return String(value).trim().toLowerCase();
}

function signature(rows: readonly Record<string, unknown>[]): string {
  return rows
    .map((row) => Object.values(row).map(cell).sort().join("\u001f"))
    .sort()
    .join("\u001e");
}

/** True when both results carry the same values, ignoring column names and order. */
export function sameRows(actual: readonly Record<string, unknown>[], expected: readonly Record<string, unknown>[]): boolean {
  return signature(actual) === signature(expected);
}

function isExample(question: string): boolean {
  return (EXAMPLES as readonly string[]).includes(question);
}

/** Compare a desk answer to the compiler for one of the five harbor questions. */
export function gradeExample(question: string, rows: readonly Record<string, unknown>[]): { pass: boolean } | null {
  const text = question.trim();
  if (!isExample(text)) return null;
  const plan = compile(text);
  if (!plan.ok) return { pass: false };
  try {
    const expected = execute(guardSql(plan.sql.replace(/\n{2,}/g, "\n")));
    return { pass: sameRows(rows, expected) };
  } catch {
    return { pass: false };
  }
}
