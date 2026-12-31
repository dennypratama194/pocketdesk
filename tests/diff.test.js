const test = require("node:test");
const assert = require("node:assert/strict");
const { escapeHTML, buildDiffHTML, buildEdits, buildHunks, tokenizeForDiff } = require("../diff.js");

test("escapeHTML escapes markup-sensitive characters", () => {
  assert.equal(
    escapeHTML(`<script a="b">'&</script>`),
    "&lt;script a=&quot;b&quot;&gt;&#039;&amp;&lt;/script&gt;"
  );
});

test("diff output never injects raw user markup", () => {
  const html = buildDiffHTML("safe text", "<img src=x onerror=alert(1)> text");
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;/);
});

test("tokenizer preserves explicit line breaks", () => {
  assert.deepEqual(tokenizeForDiff("one\ntwo"), ["one", "\n", "two"]);
});

test("punctuation changes highlight only the punctuation", () => {
  assert.deepEqual(tokenizeForDiff("Hi there, you?"), ["Hi", "there", ",", "you", "?"]);
  const html = buildDiffHTML("Hi there how are you", "Hi there, how are you");
  assert.match(html, /<span>there<\/span><span style="[^"]+">,<\/span> <span>how /);
});


test("buildHunks gives separate corrections that rebuild the refined text", () => {
  for (const [original, refined] of [
    ["this sentense has a eror", "this sentence has an error"],
    ["She went store yesterday", "She went to the store yesterday"],
    ["Hi there how are you", "Hi there, how are you"],
    ["I will discuss about it", "I will discuss it"],
    ["so it works", "It works"],
  ]) {
    const hunks = buildHunks(original, refined);
    const rebuilt = [...hunks].reverse().reduce((text, h) => text.slice(0, h.start) + h.replacement + text.slice(h.end), original);
    assert.equal(rebuilt, refined);
    assert.ok(hunks.every((h) => h.end > h.start && h.replacement), "every hunk can be underlined");
  }
  assert.deepEqual(buildHunks("same text here", "same text here"), []);
});

test("buildEdits rebuilds the refined text exactly and leaves every kept word out", () => {
  for (const [original, refined] of [
    ["Check teh reprot pleas", "Check the report please"],
    ["She went store , yesterday", "She went to the store yesterday."],
    ["two  spaces\nand a line", "Two spaces\n\nand a line"],
    ["so it works 😀", "It works 😃"],
    ["one", "two three"],
  ]) {
    const edits = buildEdits(original, refined);
    const rebuilt = [...edits].reverse().reduce((text, e) => text.slice(0, e.start) + e.replacement + text.slice(e.end), original);
    assert.equal(rebuilt, refined);
    assert.ok(edits.every((e) => !/^[\uDC00-\uDFFF]/.test(e.replacement)), "no emoji is cut in half");
  }
  assert.deepEqual(buildEdits("I has a apple today", "I have a apple today"), [{ start: 4, end: 5, replacement: "ve" }]);
  assert.deepEqual(buildEdits("same text", "same text"), []);
});
