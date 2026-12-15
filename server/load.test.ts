import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOAD_QUESTION } from "../shared/examples.ts";
import { MAX_PEOPLE, SLOT_CHOICES, SWEEP_PEOPLE } from "../shared/latency.ts";
import { ask } from "./ask.ts";
import { handle } from "./handle.ts";
import { runBurst, runLoad, runSweep } from "./load.ts";
import { compile } from "./planner.ts";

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

  it("asks the model for a desk question instead of returning compiled SQL", async () => {
    const question = "Average delay by flag";
    const plan = compile(question);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const response = await handle(
      new Request("http://bench.local/api/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question }),
      }),
    );
    const body = (await response.json()) as { sql?: string; planner?: string; model?: string; error?: string };
    assert.notEqual(body.sql, plan.sql);
    if (process.env.OPENAI_API_KEY) {
      assert.equal(response.status, 200);
      assert.equal(body.planner, "model");
      assert.ok(body.model);
      assert.match(body.sql ?? "", /^SELECT/i);
      return;
    }
    assert.equal(response.status, 422);
    assert.match(body.error ?? "", /model/i);
    await assert.rejects(() => ask(question, { cache: false, paceMs: 0, source: "desk" }), /model/i);
  });

  it("serves a burst from one generation when the cache is on", async () => {
    const report = await runBurst({ people: 24, slots: 2, question: LOAD_QUESTION, paceMs: 40, cache: true });
    assert.equal(report.errors, 0);
    assert.ok(report.p95Ms < 5, `p95 ${report.p95Ms}`);
    assert.equal(report.run.entries.filter((entry) => entry.cache).length, 23);
    assert.equal(report.run.entries.filter((entry) => entry.generateMs >= 10).length, 1);
  });

  it("sweeps every slot width without calling the model", async () => {
    const report = await runSweep(LOAD_QUESTION, 5);
    assert.equal(report.paceMs, 5);
    assert.equal(report.points.length, SLOT_CHOICES.length * SWEEP_PEOPLE.length);
    const at = (people: number, slots: number) =>
      report.points.find((point) => point.people === people && point.slots === slots);
    const narrow = at(MAX_PEOPLE, SLOT_CHOICES[0]);
    const wide = at(MAX_PEOPLE, SLOT_CHOICES[2]);
    assert.ok(narrow && wide);
    assert.ok(narrow.p95 > wide.p95 + 40, `${narrow.p95} vs ${wide.p95}`);
  });

  it("rejects a model the desk does not offer", async () => {
    const response = await handle(
      new Request("http://bench.local/api/load", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ people: 1, slots: 1, question: LOAD_QUESTION, model: "gpt-6.3-astra" }),
      }),
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? "", /gpt-6-luna or gpt-6.1-terra/);
  });

  it("fails each person when the model is not configured", async () => {
    const previous = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const report = await runLoad(3, 2, LOAD_QUESTION);
      assert.equal(report.errors, 3);
      assert.equal(report.run.entries.length, 3);
      assert.deepEqual(
        report.run.entries.map((entry) => entry.user).sort((a, b) => a - b),
        [1, 2, 3],
      );
      assert.ok(
        report.run.entries.every((entry) => !entry.ok && entry.rows === 0 && entry.error === "The model did not answer."),
      );
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });
});
