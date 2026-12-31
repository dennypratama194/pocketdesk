const test = require("node:test");
const assert = require("node:assert/strict");
const { zip, crc32 } = require("../zip.js");

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("writes a stored archive with matching headers and directory", async () => {
  const files = [
    { name: "a.png", blob: new Blob([new Uint8Array([1, 2, 3])]) },
    { name: "b.png", blob: new Blob([new Uint8Array([4, 5])]) },
  ];
  const bytes = Buffer.from(await (await zip(files, { date: new Date(2026, 0, 2, 3, 4, 6) })).arrayBuffer());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt32LE(18), 3);
  assert.equal(bytes.subarray(30, 35).toString(), "a.png");
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 10), 2);
  const directory = bytes.readUInt32LE(end + 16);
  assert.equal(bytes.readUInt32LE(directory), 0x02014b50);
  assert.equal(bytes.readUInt32LE(directory + 16), crc32(new Uint8Array([1, 2, 3])));
  const second = directory + 46 + 5;
  assert.equal(bytes.readUInt32LE(second + 42), 30 + 5 + 3);
  assert.equal(bytes.subarray(second + 46, second + 51).toString(), "b.png");
});
