import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOAD_QUESTION } from "../shared/examples.ts";
import { ask } from "./ask.ts";
import { handle } from "./handle.ts";
import { runBurst } from "./load.ts";

describe("load", { concurrency: 1 }, () => {
  it("queues when slots run out, while SQL stays cheap", async () => {
    const wide = await runBurst({ people: 8, slots: 4, question: LOAD_QUESTION, paceMs: 40 });
    const narrow = await runBurst({ people: 8, slots: 1, question: LOAD_QUESTION, paceMs: 40 });

    assert.equal(wide.errors, 0);
    assert.equal(narrow.errors, 0);
    assert.ok(narrow.p95Ms > wide.p95Ms + 100, `narrow ${narrow.p95Ms} wide ${wide.p95Ms}`);
    assert.ok(narrow.sqlP50Ms < 30, `sql ${narrow.sqlP50Ms}`);
    assert.ok(narrow.p95Ms > narrow.sqlP50Ms * 5);
    assert.ok(narrow.queueP50Ms > wide.queueP50Ms);
    assert.equal(wide.run.entries.length, 8);
    assert.deepEqual(
      wide.run.entries.map((entry) => entry.user).sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6, 7, 8],
    );
    assert.ok(wide.run.entries.every((entry) => entry.ok && entry.rows > 0 && entry.finishedMs >= 0));
  });

  it("replaces the log when a new calculation starts", async () => {
    const first = await runBurst({ people: 3, slots: 1, question: LOAD_QUESTION, paceMs: 15 });
    const second = await runBurst({ people: 2, slots: 2, question: LOAD_QUESTION, paceMs: 15 });
    assert.equal(second.run.id, first.run.id + 1);
    assert.equal(second.run.entries.length, 2);
    assert.ok(second.run.entries.every((entry) => entry.user === 1 || entry.user === 2));
  });

  it("serves a repeated desk question from cache", async () => {
    const first = await ask(LOAD_QUESTION, { cache: true, paceMs: 0, source: "desk" });
    const second = await ask(LOAD_QUESTION, { cache: true, paceMs: 0, source: "desk" });
    assert.equal(second.planner, "cache");
    assert.equal(second.cache, true);
    assert.equal(second.timing.queueMs, 0);
    assert.ok(second.rows.length > 0);
    assert.ok(second.timing.totalMs <= first.timing.totalMs);
  });

  it("answers through the HTTP handler", async () => {
    const response = await handle(
      new Request("http://bench.local/api/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Average delay by flag" }),
      }),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("server-timing") ?? "", /sql;dur=/);
    const body = (await response.json()) as { sql: string; rows: unknown[] };
    assert.match(body.sql, /^SELECT/i);
    assert.ok(body.rows.length > 0);
  });
});
