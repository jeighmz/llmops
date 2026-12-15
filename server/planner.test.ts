import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXAMPLES } from "../shared/examples.ts";
import { execute } from "./db.ts";
import { compile } from "./planner.ts";
import { guardSql } from "./sqlGuard.ts";

describe("planner", () => {
  for (const question of EXAMPLES) {
    it(question, () => {
      const plan = compile(question);
      assert.equal(plan.ok, true);
      if (!plan.ok) return;
      const rows = execute(guardSql(plan.sql));
      assert.ok(rows.length > 0, plan.sql);
    });
  }

  it("ranks berths by delay", () => {
    const plan = compile("Which berth has the longest average delay?");
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const rows = execute(guardSql(plan.sql));
    assert.ok("berth" in (rows[0] ?? {}));
    const first = Number(rows[0]?.avg_delay_min);
    const second = Number(rows[1]?.avg_delay_min);
    assert.ok(first >= second);
  });

  it("finds a vessel that cannot fit North 2", () => {
    const plan = compile("Which vessels cannot fit in North 2?");
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const rows = execute(guardSql(plan.sql));
    assert.ok(rows.some((row) => row.vessel === "Mare"));
  });

  it("counts container ships under the Panama flag", () => {
    const plan = compile("How many container ships fly Panama?");
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const rows = execute(guardSql(plan.sql));
    assert.ok(Number(rows[0]?.vessels) >= 1);
  });

  it("answers a few more desk questions", () => {
    for (const question of ["What is the busiest berth?", "Which vessels are alongside?", "List the berths"]) {
      const plan = compile(question);
      assert.equal(plan.ok, true, question);
      if (!plan.ok) continue;
      assert.ok(execute(guardSql(plan.sql)).length > 0, question);
    }
  });

  it("refuses writes", () => {
    assert.equal(compile("drop the vessels table").ok, false);
    assert.throws(() => guardSql("DELETE FROM vessels"));
    assert.throws(() => guardSql("SELECT * FROM vessels; DROP TABLE vessels"));
    assert.throws(() => guardSql("SELECT * FROM vessels -- hide"));
  });
});
