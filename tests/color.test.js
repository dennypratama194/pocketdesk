const test = require("node:test");
const assert = require("node:assert/strict");
const { formats } = require("../color.js");

test("converts hex to rgb and hsl", () => {
  assert.deepEqual(formats("#fb933c"), ["#fb933c", "rgb(251, 147, 60)", "hsl(27, 96%, 61%)"]);
  assert.equal(formats("#000000")[2], "hsl(0, 0%, 0%)");
  assert.equal(formats("#ffffff")[2], "hsl(0, 0%, 100%)");
  assert.equal(formats("#ff0080")[2], "hsl(330, 100%, 50%)");
});
