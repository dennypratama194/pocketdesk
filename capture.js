const statusText = document.getElementById("status");

async function render() {
  const id = location.hash.slice(1);
  const page = await chrome.runtime.sendMessage({ type: "quill-capture-result", id });
  const gone = "This screenshot is gone. Capture the page again.";
  if (!page) throw new Error(gone);

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  let scale = 0;

  for (let index = 0; index < page.count; index += 1) {
    const shot = await chrome.runtime.sendMessage({ type: "quill-capture-shot", id, index });
    if (!shot) throw new Error(gone);
    const image = new Image();
    image.src = shot.url;
    await image.decode();
    if (!scale) {
      scale = image.width / page.viewWidth;
      canvas.width = image.width;
      canvas.height = Math.round(page.height * scale);
    }
    const { panel } = page;
    if (!panel) {
      // Cropped to the view height so a horizontal scrollbar isn't repeated.
      const height = Math.min(image.height, Math.round(page.viewHeight * scale));
      context.drawImage(image, 0, 0, image.width, height, 0, Math.round(shot.y * scale), image.width, height);
      continue;
    }
    // A scrolling panel: keep the first shot whole, then add only the panel.
    const [left, top, width, height] = [panel.left, panel.top, panel.width, panel.height].map((n) => Math.round(n * scale));
    if (index === 0) {
      context.drawImage(image, 0, 0);
      // Stretch the bottom pixel row so the sidebar colors carry on downwards.
      context.drawImage(image, 0, image.height - 1, image.width, 1, 0, image.height, image.width, canvas.height - image.height);
    }
    const y = top + Math.round(shot.y * scale);
    context.drawImage(image, left, top, width, height, left, y, width, height);
    const below = image.height - top - height;
    if (index === page.count - 1 && below > 0) {
      context.drawImage(image, 0, top + height, image.width, below, 0, y + height, image.width, below);
    }
  }

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The page is too large to turn into one image.");

  const url = URL.createObjectURL(blob);
  const download = document.getElementById("download");
  download.href = url;
  const name = `pocketdesk-screenshot-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}`;
  download.download = `${name}.png`;
  download.hidden = false;
  const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (jpeg) {
    const downloadPdf = document.getElementById("downloadPdf");
    // 0.75pt per CSS pixel keeps the page the size it looked on screen.
    downloadPdf.href = URL.createObjectURL(QuillPdf.imagePdf(jpeg, canvas.width, canvas.height, canvas.width / scale * 0.75));
    downloadPdf.download = `${name}.pdf`;
    downloadPdf.hidden = false;
  }
  const preview = document.getElementById("preview");
  preview.src = url;
  preview.hidden = false;
  statusText.textContent = page.truncated ? "The page was very long, so the bottom was cut off." : "";
}

render().catch((error) => { statusText.textContent = error.message; });
