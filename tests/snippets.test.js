const test = require("node:test");
const assert = require("node:assert/strict");
const { fromStorage, findTrigger, triggerError } = require("../snippets");

test("reads only snippet keys from storage", () => {
  assert.deepEqual([...fromStorage({ "snippet:/a1": "A", model: "x" })], [["/a1", "A"]]);
});

test("expands a shortcut only at the start or after whitespace", () => {
  assert.equal(findTrigger("/sig", ["/sig"]), "/sig");
  assert.equal(findTrigger("hello\n/sig", ["/sig"]), "/sig");
  assert.equal(findTrigger("hello /sig", ["/sig"]), "/sig");
  assert.equal(findTrigger("example.com/sig", ["/sig"]), null);
  assert.equal(findTrigger("/si", ["/sig"]), null);
});

test("rejects shortcuts that are invalid or would shadow each other", () => {
  assert.equal(triggerError("/upwork2", ["/upwork1"]), null);
  assert.match(triggerError("/up", ["/upwork1"]), /clashes/);
  assert.match(triggerError("/upwork10", ["/upwork1"]), /clashes/);
  assert.match(triggerError("/sig", ["/sig"]), /exists/);
  assert.match(triggerError("/a b", []), /no spaces/);
});
