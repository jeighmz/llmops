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

function valuesOf(row: Record<string, unknown>): string[] {
  return Object.values(row).map(cell).filter((value) => value !== "");
}

/** Every value in `guest` appears in `host`. Extra host columns are ignored. */
function contained(guest: Record<string, unknown>, host: Record<string, unknown>): boolean {
  const bag = valuesOf(host);
  for (const value of valuesOf(guest)) {
    const index = bag.indexOf(value);
    if (index < 0) return false;
    bag.splice(index, 1);
  }
  return true;
}

function pick(row: Record<string, unknown>, keys: string[]): string[] {
  return keys.map((key) => cell(row[key])).filter((value) => value !== "");
}

/** The values that decide the question. Counts and other fetched columns are left out. */
function required(question: string, expected: readonly Record<string, unknown>[]): string[][] {
  const q = question.toLowerCase();
  const first = expected[0];
  if (!first) return [];
  if (q.includes("grain")) return [pick(first, ["tons"])];
  if (q.includes("fit")) return expected.map((row) => pick(row, ["vessel"]));
  if (q.includes("flag")) return expected.map((row) => pick(row, ["flag", "avg_delay_min"]));
  if (q.includes("waited")) return expected.map((row) => pick(row, ["vessel", "total_delay_min"]));
  if (q.includes("berth")) return [pick(first, ["berth", "avg_delay_min"])];
  return expected.map((row) => valuesOf(row));
}

function covers(row: Record<string, unknown>, group: string[]): boolean {
  const bag = valuesOf(row);
  return group.every((value) => {
    const index = bag.indexOf(value);
    if (index < 0) return false;
    bag.splice(index, 1);
    return true;
  });
}

/**
 * Pass when the model's rows carry the answer values and no value disagrees
 * with the compiler row it lines up with. Missing extra columns still pass.
 */
export function answersQuestion(
  question: string,
  actual: readonly Record<string, unknown>[],
  expected: readonly Record<string, unknown>[],
): boolean {
  if (actual.length === 0 || expected.length === 0) return false;
  if (!actual.every((row) => expected.some((host) => contained(row, host)))) return false;
  return required(question, expected).every((group) => group.length > 0 && actual.some((row) => covers(row, group)));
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
    return { pass: answersQuestion(text, rows, expected) };
  } catch {
    return { pass: false };
  }
}
