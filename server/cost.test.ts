import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callCostUsd, sumCallCostUsd } from "../shared/cost.ts";
import { formatUsd } from "../src/format.ts";
import { runBurst } from "./load.ts";

describe("cost", () => {
  it("prices one gpt-6-luna call from its input and output tokens", () => {
    const cost = callCostUsd("gpt-6-luna", { input: 1_000_000, output: 2_000_000 });
    assert.equal(cost, 1.1);
    assert.equal(callCostUsd("gpt-6-luna-2026-11-01", { input: 1_000_000, output: 0 }), 0.1);
    assert.equal(callCostUsd("gpt-6.3-astra", { input: 0, output: 1_000_000 }), 40);
    assert.equal(callCostUsd("some-other-model", { input: 10, output: 10 }), null);
  });

  it("sums each priced call and skips a call with no rate", () => {
    const total = sumCallCostUsd([
      { model: "gpt-6-luna", tokens: { input: 0, output: 1_000_000 } },
      { model: "gpt-6-luna", tokens: { input: 0, output: 1_000_000 } },
      { model: "some-other-model", tokens: { input: 10, output: 10 } },
      {},
    ]);
    assert.equal(total, 1);
    assert.equal(sumCallCostUsd([]), null);
    assert.equal(sumCallCostUsd([{ model: "some-other-model", tokens: { input: 1, output: 1 } }]), null);
  });

  it("formats a small estimate without rounding it away", () => {
    assert.equal(formatUsd(0.00025), "$0.00025");
    assert.equal(formatUsd(1.2), "$1.20");
  });
});

describe("load question", () => {
  it("measures the question it was given, including a statement from the desk", async () => {
    const compiled = await runBurst({
      people: 2,
      slots: 2,
      question: "Average delay by flag",
      paceMs: 5,
    });
    assert.equal(compiled.run.entries.length, 2);
    assert.ok(compiled.run.entries.every((entry) => entry.ok && entry.rows > 0));

    const written = await runBurst({
      people: 2,
      slots: 2,
      question: "What color is the tide tonight?",
      paceMs: 5,
      sql: "SELECT 1 AS n",
    });
    assert.equal(written.errors, 0);
    assert.ok(written.run.entries.every((entry) => entry.ok));
  });
});
