const statusText = document.getElementById("status");
// Tall pages are cut into pieces this tall (in image pixels), so each piece stays
// readable in an image viewer and the whole page needs no single huge canvas.
const PART_HEIGHT = 8000;

async function render() {
  const id = location.hash.slice(1);
  const page = await chrome.runtime.sendMessage({ type: "quill-capture-result", id });
  const gone = "This screenshot is gone. Capture the page again.";
  if (!page) throw new Error(gone);

  let scale = 0;
  let width = 0;
  let totalHeight = 0;
  let base = null;
  const open = new Map();
  const parts = [];

  const encode = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  // Part canvases are made when first painted on and released once complete.
  function getPart(index) {
    let part = open.get(index);
    if (part) return part;
    const top = index * PART_HEIGHT;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.min(PART_HEIGHT, totalHeight - top);
    const context = canvas.getContext("2d");
    if (base) {
      context.drawImage(base, 0, -top);
      // Stretch the bottom pixel row so the sidebar colors carry on downwards.
      context.drawImage(base, 0, base.height - 1, base.width, 1, 0, base.height - top, base.width, totalHeight - base.height);
    }
    part = { canvas, context, top };
    open.set(index, part);
    return part;
  }

  function paint(image, sx, sy, sw, sh, dx, dy, dw, dh) {
    const first = Math.max(0, Math.floor(dy / PART_HEIGHT));
    const last = Math.min(Math.ceil(totalHeight / PART_HEIGHT) - 1, Math.floor((dy + dh - 1) / PART_HEIGHT));
    for (let index = first; index <= last; index += 1) {
      const part = getPart(index);
      part.context.drawImage(image, sx, sy, sw, sh, dx, dy - part.top, dw, dh);
    }
  }

  async function finish(index) {
    const part = open.get(index);
    if (!part) return;
    open.delete(index);
    const png = await encode(part.canvas, "image/png");
    if (!png) throw new Error("The page is too large to turn into one image.");
    const jpeg = await encode(part.canvas, "image/jpeg", 0.92);
    parts[index] = { png, jpeg, width: part.canvas.width, height: part.canvas.height };
  }

  // Parts the next shot can no longer paint on are complete.
  async function finishBefore(limit) {
    for (const index of [...open.keys()].sort((a, b) => a - b)) {
      if ((index + 1) * PART_HEIGHT > limit) break;
      await finish(index);
    }
  }

  for (let index = 0; index < page.count; index += 1) {
    const shot = await chrome.runtime.sendMessage({ type: "quill-capture-shot", id, index });
    if (!shot) throw new Error(gone);
    const image = new Image();
    image.src = shot.url;
    await image.decode();
    if (!scale) {
      scale = image.width / page.viewWidth;
      width = image.width;
      totalHeight = Math.round(page.height * scale);
    }
    const { panel } = page;
    let nextTop = Infinity;
    if (!panel) {
      // Cropped to the view height so a horizontal scrollbar isn't repeated.
      const height = Math.min(image.height, Math.round(page.viewHeight * scale));
      paint(image, 0, 0, image.width, height, 0, Math.round(shot.y * scale), image.width, height);
      if (index + 1 < page.count) nextTop = Math.round(page.offsets[index + 1] * scale);
    } else {
      // A scrolling panel: keep the first shot whole, then add only the panel.
      const [left, top, panelWidth, height] = [panel.left, panel.top, panel.width, panel.height].map((n) => Math.round(n * scale));
      if (index === 0) base = image;
      const y = top + Math.round(shot.y * scale);
      paint(image, left, top, panelWidth, height, left, y, panelWidth, height);
      const below = image.height - top - height;
      if (index === page.count - 1 && below > 0) {
        paint(image, 0, top + height, image.width, below, 0, y + height, image.width, below);
      }
      if (index + 1 < page.count) nextTop = top + Math.round(page.offsets[index + 1] * scale);
    }
    // A pixel or two of slack for rounding between shots.
    await finishBefore(nextTop - 2);
  }
  for (let index = 0; index * PART_HEIGHT < totalHeight; index += 1) {
    if (parts[index]) continue;
    getPart(index);
    await finish(index);
  }

  const name = `pocketdesk-screenshot-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}`;
  const previews = document.getElementById("previews");
  const preview = document.getElementById("preview");
  const pngLink = document.getElementById("download");
  const many = parts.length > 1;

  parts.forEach((part, index) => {
    const url = URL.createObjectURL(part.png);
    const image = index === 0 ? preview : preview.cloneNode();
    if (index > 0) image.removeAttribute("id");
    image.src = url;
    image.hidden = false;
    if (!many) {
      pngLink.href = url;
      pngLink.download = `${name}.png`;
      pngLink.hidden = false;
      return;
    }
    // One short link above each piece, so the top bar stays two buttons.
    const piece = document.createElement("div");
    piece.className = "piece";
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}-part-${index + 1}.png`;
    link.textContent = `Part ${index + 1} of ${parts.length} · Download PNG`;
    piece.append(link, image);
    previews.append(piece);
  });

  if (many) {
    const files = parts.map((part, index) => ({ name: `${name}-part-${index + 1}.png`, blob: part.png }));
    pngLink.href = URL.createObjectURL(await QuillZip.zip(files));
    pngLink.download = `${name}.zip`;
    pngLink.textContent = "Download all PNGs (ZIP)";
    pngLink.hidden = false;
  }

  if (parts.every((part) => part.jpeg)) {
    const downloadPdf = document.getElementById("downloadPdf");
    // 0.75pt per CSS pixel keeps the page the size it looked on screen.
    const pages = parts.map(({ jpeg, width: w, height: h }) => ({ jpeg, width: w, height: h }));
    downloadPdf.href = URL.createObjectURL(QuillPdf.imagePdf(pages, width / scale * 0.75));
    downloadPdf.download = `${name}.pdf`;
    downloadPdf.hidden = false;
  }
  statusText.textContent = page.truncated ? "The page was extremely long, so the bottom was cut off." : "";
}

render().catch((error) => { statusText.textContent = error.message; });
