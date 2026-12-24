import assert from "node:assert/strict";
import test from "node:test";
import { RegionalCounts } from "../src/regional-counts.js";

const day = new Date("2026-12-23T23:59:00Z");
const tomorrow = new Date("2026-12-24T00:01:00Z");

test("small groups are never combined across countries, regions or UTC days", () => {
  const counts = new RegionalCounts();
  for (let i = 0; i < 9; i++) counts.add("GH", "AA", day);
  counts.add("GH", "AH", day);
  counts.add("US", "AA", day);
  assert.deepEqual(counts.takeBatches(day), []);
  counts.add("GH", "AA", tomorrow);
  assert.deepEqual(counts.takeBatches(tomorrow), []);
  for (let i = 0; i < 9; i++) counts.add("GH", "AA", tomorrow);
  assert.deepEqual(counts.takeBatches(tomorrow), [
    { day: "2026-12-24", country: "GH", region: "AA", count: 10 },
  ]);
  assert.deepEqual(counts.takeBatches(tomorrow), []);
});

test("statistics reject free text, coordinates and malformed codes", () => {
  const counts = new RegionalCounts();
  for (const value of ["Greater Accra Region", "5.554", "127.0.0.1", "", "A/B"]) {
    assert.equal(counts.add("GH", value), false);
  }
  assert.equal(counts.add("Ghana", "AA"), false);
});
