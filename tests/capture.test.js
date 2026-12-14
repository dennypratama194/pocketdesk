const test = require("node:test");
const assert = require("node:assert/strict");
const { planScroll } = require("../capture-page");

test("covers the page and clamps the last shot to the bottom", () => {
  assert.deepEqual(planScroll(500, 800), [0]);
  assert.deepEqual(planScroll(800, 800), [0]);
  assert.deepEqual(planScroll(1600, 800), [0, 800]);
  assert.deepEqual(planScroll(2000, 800), [0, 800, 1200]);
});

test("rejects a zero-height viewport instead of looping", () => {
  assert.throws(() => planScroll(1200, 0), /no visible viewport/);
});
