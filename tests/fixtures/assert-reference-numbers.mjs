import assert from "node:assert/strict";

export function assertReferenceNumbers(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (const [index, value] of expected.entries()) {
    const received = actual[index];
    if (Array.isArray(value)) {
      assertReferenceNumbers(received, value);
    } else {
      assert.ok(Number.isFinite(received) && Math.abs(received - value) <= 1e-12, `Expected ${value}, received ${received}`);
    }
  }
}
