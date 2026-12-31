const test = require("node:test");
const assert = require("node:assert/strict");
const { imagePdf } = require("../pdf.js");

test("builds a PDF with correct object offsets and a page within reader limits", async () => {
  const jpeg = new Blob([new Uint8Array([255, 216, 255, 0, 255, 217])]);
  const pdf = Buffer.from(await imagePdf([{ jpeg, width: 2000, height: 40000 }, { jpeg, width: 2000, height: 8000 }], 750).arrayBuffer()).toString("latin1");
  assert.match(pdf, /^%PDF-1\.4\n/);
  assert.match(pdf, /\/MediaBox \[0 0 720 14400\]/);
  assert.match(pdf, /\/MediaBox \[0 0 750 3000\]/);
  assert.match(pdf, /\/Count 2 /);
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
  assert.equal(pdf.indexOf("xref\n0 9"), xref);
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n /gm)].map((match) => Number(match[1]));
  offsets.forEach((offset, index) => assert.ok(pdf.startsWith(`${index + 1} 0 obj`, offset)));
  assert.equal(offsets.length, 8);
});
