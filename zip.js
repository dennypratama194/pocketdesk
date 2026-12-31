// A small ZIP writer, so no library is needed. Entries are stored as they are
// (PNGs are already compressed) unless a raw-deflate function is given.
(function () {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  // files are {name, blob}; date is each entry's modified time.
  async function zip(files, { date = new Date(), deflate = null } = {}) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    const encoder = new TextEncoder();
    const body = [];
    const central = [];
    let offset = 0;

    for (const { name, blob } of files) {
      const data = new Uint8Array(await blob.arrayBuffer());
      const label = encoder.encode(name);
      const crc = crc32(data);
      const packed = deflate ? deflate(data) : data;
      const method = deflate ? 8 : 0;
      const local = new DataView(new ArrayBuffer(30));
      // Version 20, UTF-8 names, method, time, date, CRC and sizes.
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, method, 2], [10, time, 2], [12, day, 2],
        [14, crc, 4], [18, packed.length, 4], [22, data.length, 4], [26, label.length, 2], [28, 0, 2]]
        .forEach(([at, value, size]) => (size === 4 ? local.setUint32(at, value, true) : local.setUint16(at, value, true)));
      const entry = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, method, 2], [12, time, 2], [14, day, 2],
        [16, crc, 4], [20, packed.length, 4], [24, data.length, 4], [28, label.length, 2], [30, 0, 2],
        [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
        .forEach(([at, value, size]) => (size === 4 ? entry.setUint32(at, value, true) : entry.setUint16(at, value, true)));
      body.push(local, label, packed);
      central.push(entry, label);
      offset += 30 + label.length + packed.length;
    }

    const size = central.reduce((sum, part) => sum + (part.byteLength ?? part.length), 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...body, ...central, end], { type: "application/zip" });
  }

  if (typeof module === "object" && module.exports) module.exports = { zip, crc32 };
  else globalThis.QuillZip = { zip };
})();
