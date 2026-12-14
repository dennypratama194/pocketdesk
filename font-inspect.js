// Hover text to see its font; click for the details. Runs only after the popup asks.
(function () {
  const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|math|ui-[a-z-]+|-apple-system|BlinkMacSystemFont)$/i;

  // Computed font-family is a CSS list; commas inside quoted names are part of the name.
  const splitFamilies = (value) =>
    (String(value).match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,"'])+/g) || [])
      .map((token) => token.trim())
      .filter(Boolean);

  const familyName = (token) => token.replace(/^(["'])(.*)\1$/, "$2").replace(/\\(.)/g, "$1");

  // The first family in the stack that this browser can actually draw.
  function pickFamily(tokens, isAvailable) {
    const token = tokens.find((item) => GENERIC.test(item) || isAvailable(item));
    return token ? familyName(token) : "Browser default";
  }

  // Returns other color spaces (oklch, color()) unchanged.
  function toHex(color) {
    const match = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
    if (!match) return color;
    const hex = "#" + match.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, "0")).join("");
    return match[4] === undefined ? hex : `${hex} at ${Math.round(match[4] * 100)}%`;
  }

  function listen() {
    // Injected only when the user starts the font inspector, and perhaps more than once
    // per page: listen once per running copy of the extension. A copy left
    // behind by an extension update reports itself as no longer running.
    if (window !== window.top || globalThis.pocketdeskFontsReady?.()) return;
    const runtime = chrome.runtime;
    globalThis.pocketdeskFontsReady = () => Boolean(runtime?.id);
    const canvas = document.createElement("canvas").getContext("2d");
    let stopInspecting = null;

    // A family is available if it changes the width of text against a fallback.
    function isAvailable(token) {
      return ["monospace", "serif"].some((fallback) => {
        const width = (font) => {
          canvas.font = `72px ${fallback}`;
          canvas.font = `72px ${font}`;
          return canvas.measureText("mmmmmwwwwwlli10OQ&@").width;
        };
        return width(`${token}, ${fallback}`) !== width(fallback);
      });
    }

    function describe(element) {
      const style = getComputedStyle(element);
      return [
        ["Font", pickFamily(splitFamilies(style.fontFamily), isAvailable)],
        ["Stack", style.fontFamily],
        ["Size", style.fontSize],
        ["Weight", style.fontWeight],
        ["Style", style.fontStyle],
        ["Line height", style.lineHeight],
        ["Letter spacing", style.letterSpacing],
        ["Color", toHex(style.color)],
      ];
    }

    function start() {
      if (stopInspecting) return;
      const host = document.createElement("div");
      host.id = "quill-font-host";
      host.style.cssText = "all:initial;position:fixed;top:0;left:0;z-index:2147483647;";
      const root = host.attachShadow({ mode: "closed" });
      // Visible only to Quill's own scripts and tests, not to the page.
      globalThis.quillFontRoot = root;
      root.innerHTML = `<style>
        div { position: fixed; box-sizing: border-box; font: 12px/1.5 system-ui, sans-serif; color: #ededed; }
        .bar, .tip, .card { background: rgba(28,28,32,.9); backdrop-filter: blur(24px) saturate(180%); box-shadow: 0 12px 40px rgba(0,0,0,.4); border: 1px solid rgba(255,255,255,.14); border-radius: 12px; padding: 6px 10px; }
        .bar { top: 10px; right: 10px; }
        .tip, .box { pointer-events: none; }
        .box { border: 1px solid #f2f2f2; }
        .card { width: 280px; max-height: 260px; overflow: auto; overflow-wrap: anywhere; user-select: text; }
        .card span { color: #ababab; }
        button { margin-left: 8px; font: inherit; color: #f2f2f2; background: none; border: 0; cursor: pointer; }
        [hidden] { display: none; }
      </style>
      <div class="box" hidden></div><div class="tip" hidden></div><div class="card" hidden></div>
      <div class="bar">Hover text, click for details · Esc to exit<button type="button">Exit</button></div>`;
      const box = root.querySelector(".box");
      const tip = root.querySelector(".tip");
      const card = root.querySelector(".card");
      document.documentElement.appendChild(host);

      // Keep a panel inside the viewport, next to the pointer.
      const place = (panel, x, y) => {
        panel.hidden = false;
        panel.style.left = `${Math.max(4, Math.min(x + 12, innerWidth - panel.offsetWidth - 4))}px`;
        panel.style.top = `${Math.max(4, Math.min(y + 16, innerHeight - panel.offsetHeight - 4))}px`;
      };

      function hover(event) {
        const element = event.composedPath()[0];
        if (element === host || !(element instanceof Element)) {
          box.hidden = tip.hidden = true;
          return;
        }
        const rect = element.getBoundingClientRect();
        Object.assign(box.style, {
          left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
        });
        box.hidden = false;
        const [[, font], , [, size], [, weight]] = describe(element);
        tip.textContent = `${font} · ${size} · ${weight}`;
        place(tip, event.clientX, event.clientY);
      }

      // Keep the page from reacting (following links, pressing buttons) while inspecting.
      function swallow(event) {
        if (event.target === host) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type !== "click" || !event.isTrusted) return;
        card.textContent = "";
        for (const [label, value] of describe(event.composedPath()[0])) {
          const row = document.createElement("div");
          const name = document.createElement("span");
          row.style.position = "static";
          name.textContent = `${label}: `;
          row.append(name, value);
          card.append(row);
        }
        tip.hidden = true;
        place(card, event.clientX, event.clientY);
      }

      function escape(event) {
        if (event.key !== "Escape" || !event.isTrusted) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        stopInspecting();
      }

      const listeners = [
        ["mouseover", hover], ["mousemove", hover], ["keydown", escape],
        ...["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick"].map((type) => [type, swallow]),
      ];
      for (const [type, handler] of listeners) window.addEventListener(type, handler, true);
      const hideOnScroll = () => { box.hidden = tip.hidden = true; };
      window.addEventListener("scroll", hideOnScroll, true);

      stopInspecting = () => {
        for (const [type, handler] of listeners) window.removeEventListener(type, handler, true);
        window.removeEventListener("scroll", hideOnScroll, true);
        host.remove();
        stopInspecting = null;
      };
      root.querySelector("button").addEventListener("click", (event) => {
        if (event.isTrusted) stopInspecting();
      });
    }

    chrome.runtime.onMessage.addListener((message, _sender, reply) => {
      if (message?.type === "quill-fonts-start") {
        start();
        reply({});
      }
      // The inspector must not appear in screenshots.
      if (message?.type === "quill-capture-start") stopInspecting?.();
    });
  }

  if (typeof module === "object" && module.exports) module.exports = { splitFamilies, pickFamily, toHex };
  else listen();
})();
