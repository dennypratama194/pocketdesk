const test = require("node:test");
const assert = require("node:assert/strict");
const { splitFamilies, pickFamily, toHex } = require("../font-inspect");

test("splits a font stack without breaking quoted names", () => {
  assert.deepEqual(splitFamilies('"Foo, Bar", Arial, sans-serif'), ['"Foo, Bar"', "Arial", "sans-serif"]);
});

test("picks the first family that can be drawn", () => {
  const tokens = ['"Missing Font"', "Arial", "serif"];
  assert.equal(pickFamily(tokens, (token) => token === "Arial"), "Arial");
  assert.equal(pickFamily(tokens, () => false), "serif");
  assert.equal(pickFamily(['"Missing"'], () => false), "Browser default");
});

test("shows rgb colors as hex and leaves other color spaces alone", () => {
  assert.equal(toHex("rgb(20, 196, 122)"), "#14c47a");
  assert.equal(toHex("rgba(0, 0, 0, 0.5)"), "#000000 at 50%");
  assert.equal(toHex("oklch(0.7 0.1 150)"), "oklch(0.7 0.1 150)");
});
