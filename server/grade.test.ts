import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXAMPLES } from "../shared/examples.ts";
import { execute } from "./db.ts";
import { gradeExample, sameRows } from "./grade.ts";
import { compile } from "./planner.ts";
import { guardSql } from "./sqlGuard.ts";

describe("grade", () => {
  it("passes a compiler answer and fails a different one", () => {
    for (const question of EXAMPLES) {
      const plan = compile(question);
      assert.equal(plan.ok, true, question);
      if (!plan.ok) continue;
      const rows = execute(guardSql(plan.sql));
      assert.equal(gradeExample(question, rows)?.pass, true, question);
      assert.equal(gradeExample(question, [])?.pass, false, question);
    }
    assert.equal(gradeExample("What color is the tide?", []), null);
  });

  it("passes the answer without the compiler's extra columns", () => {
    const cases: Array<{ question: (typeof EXAMPLES)[number]; keys: string[]; winnerOnly: boolean }> = [
      { question: EXAMPLES[0], keys: ["berth", "avg_delay_min"], winnerOnly: true },
      { question: EXAMPLES[1], keys: ["tons"], winnerOnly: true },
      { question: EXAMPLES[2], keys: ["vessel"], winnerOnly: false },
      { question: EXAMPLES[3], keys: ["flag", "avg_delay_min"], winnerOnly: false },
      { question: EXAMPLES[4], keys: ["vessel", "total_delay_min"], winnerOnly: false },
    ];
    for (const { question, keys, winnerOnly } of cases) {
      const plan = compile(question);
      assert.equal(plan.ok, true, question);
      if (!plan.ok) continue;
      const rows = execute(guardSql(plan.sql));
      const source = winnerOnly ? rows.slice(0, 1) : rows;
      const narrow = source.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])));
      assert.equal(gradeExample(question, narrow)?.pass, true, question);
    }
  });

  it("rejects a wrong answer that drops a required value", () => {
    assert.equal(gradeExample(EXAMPLES[1], [{ tons: 1 }])?.pass, false);
    const plan = compile(EXAMPLES[2]);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const rows = execute(guardSql(plan.sql));
    const dropped = rows.slice(1).map((row) => ({ vessel: row.vessel }));
    assert.equal(gradeExample(EXAMPLES[2], dropped)?.pass, false);
  });

  it("matches values when the column names differ, and rejects a different number", () => {
    assert.equal(sameRows([{ tons: 10, commodity: "Grain" }], [{ amount: 10.04, name: "grain" }]), true);
    assert.equal(sameRows([{ tons: 10 }], [{ tons: 10.2 }]), false);
  });
});
