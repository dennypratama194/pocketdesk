// Popup color picker. Values are copied on click; the last 16 picks stay on this device.
(() => {
  const button = document.getElementById("pickColorBtn");
  const valuesEl = document.getElementById("colorValues");
  const historyEl = document.getElementById("colorHistory");
  const status = document.getElementById("colorStatus");

  async function copy(row) {
    try {
      await navigator.clipboard.writeText(row.value);
    } catch (_) {
      flashStatus(status, "Could not copy. Click a value to try again.", "error");
      return;
    }
    status.className = "status";
    for (const other of valuesEl.children) {
      other.classList.toggle("copied", other === row);
      other.lastChild.textContent = other === row ? "Copied ✓" : "Copy";
    }
  }

  // Shows one color and returns its hex row, ready to copy.
  function show(hex) {
    document.getElementById("colorEmptyHint").hidden = true;
    document.getElementById("colorCard").hidden = false;
    document.getElementById("colorPreview").style.background = hex;
    valuesEl.replaceChildren(...QuillColor.formats(hex).map((value, i) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "color-row";
      row.value = value;
      for (const [tag, text] of [["small", ["HEX", "RGB", "HSL"][i]], ["code", value], ["em", "Copy"]]) {
        row.appendChild(document.createElement(tag)).textContent = text;
      }
      row.addEventListener("click", () => copy(row));
      return row;
    }));
    for (const swatch of historyEl.children) swatch.setAttribute("aria-pressed", String(swatch.title === hex));
    return valuesEl.firstChild;
  }

  function showHistory(colors) {
    historyEl.replaceChildren(...colors.map((hex) => {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "swatch";
      swatch.style.background = hex;
      swatch.title = hex;
      swatch.setAttribute("aria-label", "Show and copy " + hex);
      swatch.addEventListener("click", () => copy(show(hex)));
      return swatch;
    }));
  }

  async function readHistory() {
    const { colorHistory } = await chrome.storage.local.get("colorHistory");
    return Array.isArray(colorHistory) ? colorHistory : [];
  }

  button.addEventListener("click", async () => {
    if (!window.EyeDropper) {
      flashStatus(status, "This browser has no eyedropper.", "error");
      return;
    }
    let hex;
    try {
      hex = (await new EyeDropper().open()).sRGBHex;
    } catch (error) {
      if (error.name !== "AbortError") flashStatus(status, error.message, "error");
      return;
    }
    const colors = [hex, ...(await readHistory()).filter((c) => c !== hex)].slice(0, 16);
    showHistory(colors);
    const row = show(hex);
    await chrome.storage.local.set({ colorHistory: colors }); // saved first, in case the popup closes
    await copy(row);
  });

  readHistory().then((colors) => {
    showHistory(colors);
    if (colors[0]) show(colors[0]);
  });
})();
