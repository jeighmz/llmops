import assert from "node:assert/strict";
import { it } from "node:test";
import { MAX_PEOPLE, SLOT_CHOICES, SWEEP_PEOPLE, expectedP95, nearestSweepPeople } from "../shared/latency.ts";

it("p95 stays flat until the slots are full, then steps up", () => {
  assert.equal(expectedP95(1, 4, 100), 100);
  assert.equal(expectedP95(4, 4, 100), 100);
  assert.equal(expectedP95(5, 4, 100), 200);
  assert.ok(expectedP95(MAX_PEOPLE, SLOT_CHOICES[0], 100) > expectedP95(MAX_PEOPLE, SLOT_CHOICES[2], 100));
});

it("snaps a people count to the nearest sweep stop", () => {
  assert.equal(nearestSweepPeople(1), 1);
  assert.equal(nearestSweepPeople(12), 1);
  assert.equal(nearestSweepPeople(13), 1);
  assert.equal(nearestSweepPeople(150), 100);
  assert.equal(nearestSweepPeople(150.1), 200);
  assert.equal(nearestSweepPeople(MAX_PEOPLE), SWEEP_PEOPLE[SWEEP_PEOPLE.length - 1]);
});

it("p95 never falls as more people arrive", () => {
  for (const slots of SLOT_CHOICES) {
    let previous = 0;
    for (let people = 1; people <= MAX_PEOPLE; people += 1) {
      const next = expectedP95(people, slots, 100);
      assert.ok(next >= previous);
      previous = next;
    }
  }
});
