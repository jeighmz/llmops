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

  it("matches values when the column names differ, and rejects a different number", () => {
    assert.equal(sameRows([{ tons: 10, commodity: "Grain" }], [{ amount: 10.04, name: "grain" }]), true);
    assert.equal(sameRows([{ tons: 10 }], [{ tons: 10.2 }]), false);
  });
});
