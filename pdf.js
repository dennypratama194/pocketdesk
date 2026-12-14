// A one-page PDF holding a single JPEG, so no PDF library is needed.
(function () {
  // PDF readers reject pages larger than 14400 points on a side.
  const MAX_SIDE = 14400;

  // width and height are the JPEG's pixels; points is the wanted page width.
  function imagePdf(jpeg, width, height, points) {
    const scale = Math.min(points / width, MAX_SIDE / width, MAX_SIDE / height);
    const w = +(width * scale).toFixed(2);
    const h = +(height * scale).toFixed(2);
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    const objects = [
      ["<< /Type /Catalog /Pages 2 0 R >>"],
      ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
      [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`],
      [`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>\nstream\n`, jpeg, "\nendstream"],
      [`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`],
    ];
    // Everything but the JPEG is ASCII, so string length equals byte length.
    const parts = ["%PDF-1.4\n"];
    let length = parts[0].length;
    const add = (part) => { parts.push(part); length += part.size ?? part.length; };
    const offsets = objects.map((object, index) => {
      const offset = length;
      for (const part of [`${index + 1} 0 obj\n`, ...object, "\nendobj\n"]) add(part);
      return offset;
    });
    const xref = length;
    add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    for (const offset of offsets) add(`${String(offset).padStart(10, "0")} 00000 n \n`);
    add(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: "application/pdf" });
  }

  if (typeof module === "object" && module.exports) module.exports = { imagePdf };
  else globalThis.QuillPdf = { imagePdf };
})();
