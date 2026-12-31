// Optional "check as you type": underlines mistakes in the paragraph being typed
// and offers each correction on click. The page's own DOM is never modified
// until a correction is accepted.
const QuillLiveCheck = (() => {
  const PAUSE_MS = 1500;
  const RETRY_AFTER_ERROR_MS = 60000;
  const MAX_PARAGRAPH_CHARS = 2000;
  const MIN_WORDS = 3;
  const CACHE_SIZE = 200;
  const MAX_PARALLEL = 8;
  const BLOCKS = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIGURE|FOOTER|H[1-6]|HEADER|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TD|TH|TR|UL)$/;
  const MIRRORED = [
    "direction", "fontFamily", "fontSize", "fontStretch", "fontStyle", "fontVariant", "fontWeight",
    "letterSpacing", "lineHeight", "overflowWrap", "paddingTop", "paddingRight", "paddingBottom",
    "paddingLeft", "tabSize", "textAlign", "textIndent", "textTransform", "whiteSpace",
    "wordBreak", "wordSpacing", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
  ];

  function listen(isSiteDisabled, send) {
    let enabled = false;
    let field = null; // the editor last typed in
    let typingTimer = null;
    let refreshTimer = null;
    let busy = false;
    let pausedUntil = 0; // after an error
    let nextCheckAt = 0; // when the per-minute limit allows the next request
    let lastError = "";
    let overlay = null;
    let popover = null;
    let marks = []; // underlines currently drawn
    let drawnState = null; // the field as it was when the underlines were drawn
    let frame = 0;
    const checked = new Map(); // paragraph text -> its remaining corrections
    const existing = new WeakMap(); // editor -> paragraphs it held before the user touched it

    QuillPageSettings.ready(({ liveCheck }) => { enabled = liveCheck === true; });
    QuillPageSettings.onChange((changes) => {
      if (!changes.liveCheck) return;
      enabled = changes.liveCheck.newValue === true;
      if (!enabled) stop();
    });

    const active = () => enabled && !isSiteDisabled();

    // Editors such as WhatsApp's cancel the browser's edit and write the text
    // themselves, so no "input" event follows. "beforeinput" and "paste" still do.
    for (const type of ["beforeinput", "input", "paste"]) document.addEventListener(type, noteEdit, true);

    function noteEdit(event) {
      if (!event.isTrusted || !active()) return;
      const element = QuillEditors.getDeepActiveElement(document);
      if (!isCheckable(element)) return;
      if (!existing.has(element)) existing.set(element, new Set(paragraphs(readField(element).text)));
      field = element;
      closePopover();
      scheduleCheck();
      if (event.type === "input") draw();
    }

    function scheduleCheck() {
      clearTimeout(typingTimer);
      typingTimer = setTimeout(check, Math.max(PAUSE_MS, nextCheckAt - Date.now()));
    }

    document.addEventListener("click", (event) => {
      if (!event.isTrusted || (!popover && !marks.length)) return;
      if (popover && event.composedPath().includes(popover)) return;
      closePopover();
      const mark = marks.find(({ rect }) =>
        event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom + 3);
      if (mark && event.composedPath().includes(field)) openPopover(mark);
    }, true);

    document.addEventListener("keydown", (event) => {
      if (event.isTrusted && event.key === "Escape") closePopover();
    }, true);
    // Scroll and resize listeners are added only while underlines are drawn
    // (see startRefreshing), so other pages pay nothing when they scroll.

    function isCheckable(element) {
      if (!QuillEditors.isTextInput(element)) return false;
      // Single-line inputs are mostly search boxes, names and addresses.
      if (element.tagName === "INPUT") return false;
      // Code editors and sensitive fields turn spellcheck off.
      return element.spellcheck !== false;
    }

    // The editor's text as lines, plus a way back from offsets to DOM positions.
    function readField(element) {
      if (!element.isContentEditable) {
        return { text: element.value, caret: element.selectionStart ?? element.value.length, runs: null };
      }
      let text = "";
      const runs = [];
      const breaksByParent = new Map(); // text nodes mostly share a parent; read its style once
      const keepsBreaks = (parent) => {
        if (!breaksByParent.has(parent)) breaksByParent.set(parent, /pre|break-spaces/.test(getComputedStyle(parent).whiteSpace));
        return breaksByParent.get(parent);
      };
      const newline = () => { if (text && !text.endsWith("\n")) text += "\n"; };
      const walk = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          runs.push({ node, start: text.length });
          text += keepsBreaks(node.parentElement || element) ? node.data : node.data.replace(/\n/g, " ");
        } else if (node.nodeName === "BR") {
          text += "\n";
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const block = node !== element && BLOCKS.test(node.nodeName);
          if (block) newline();
          node.childNodes.forEach(walk);
          if (block) newline();
        }
      };
      walk(element);

      let caret = text.length;
      const selection = QuillEditors.getSelectionFor(element);
      const node = selection?.focusNode;
      if (node && element.contains(node)) {
        const run = runs.find((candidate) => candidate.node === node);
        if (run) {
          caret = run.start + selection.focusOffset;
        } else {
          const point = document.createRange();
          point.setStart(node, selection.focusOffset);
          const before = runs.filter((candidate) => point.comparePoint(candidate.node, 0) < 0).pop();
          caret = before ? before.start + before.node.length : 0;
        }
      }
      return { text, caret, runs };
    }

    const paragraphs = (text) => text.split("\n").map((line) => line.trim());

    // Everything typed, pasted or changed, plus the paragraph under the caret.
    function pending() {
      const content = readField(field);
      const start = content.text.lastIndexOf("\n", content.caret - 1) + 1;
      const current = content.text.slice(start).split("\n")[0].trim();
      const before = existing.get(field);
      return [...new Set(paragraphs(content.text))].filter((paragraph) =>
        (paragraph === current || !before?.has(paragraph)) &&
        !checked.has(paragraph) &&
        paragraph.length <= MAX_PARAGRAPH_CHARS &&
        paragraph.split(/\s+/).length >= MIN_WORDS);
    }

    async function check() {
      if (busy || !active() || !field?.isConnected || Date.now() < pausedUntil) return;
      const queue = pending().slice(0, MAX_PARALLEL);
      // Still draw: the editor may have changed without telling us.
      if (!queue.length) return draw();

      busy = true;
      // Waits for every reply, because the limit can be reached halfway through.
      const results = await Promise.allSettled(queue.map(async (paragraph) => {
        remember(paragraph, QuillDiff.buildHunks(paragraph, await send(paragraph)));
      }));
      busy = false;
      const error = results.find((result) => result.status === "rejected")?.reason;
      // Orphaned by an extension reload: retrying can never work. Stay quiet;
      // the next manual Fix explains it and offers a refresh.
      if (error?.code === "context-lost") {
        pausedUntil = Infinity;
        return;
      }
      if (error?.retryAfterMs) {
        // A long paste: the rest follows by itself, so there is nothing to report.
        nextCheckAt = Date.now() + error.retryAfterMs;
      } else if (error) {
        pausedUntil = Date.now() + RETRY_AFTER_ERROR_MS;
        // Say it once; repeating it after every pause would get in the way of typing.
        // Never replace a Fix or Rewrite suggestion the user is reading.
        if (error.message !== lastError && !QuillSuggestionUI.isOpen()) QuillSuggestionUI.showErrorBox(error.message, error.code);
        lastError = error.message;
      } else {
        lastError = "";
      }
      draw();
      // The text may have changed while the model was working.
      scheduleCheck();
    }

    function remember(paragraph, hunks) {
      checked.set(paragraph, hunks);
      if (checked.size > CACHE_SIZE) checked.delete(checked.keys().next().value);
    }

    // Underlines follow from the current text, so an edited paragraph loses its
    // marks without any offset bookkeeping.
    function draw() {
      marks = [];
      overlay?.layer.replaceChildren();
      // Without any correction to show, skip reading the editor on every keystroke.
      if (!active() || !field?.isConnected || !hasCorrections()) return stopRefreshing();

      const content = readField(field);
      const found = [];
      let offset = 0;
      for (const line of content.text.split("\n")) {
        const paragraph = line.trim();
        const lead = offset + line.length - line.trimStart().length;
        for (const hunk of checked.get(paragraph) || []) {
          found.push({ paragraph, hunk, start: lead + hunk.start, end: lead + hunk.end });
        }
        offset += line.length + 1;
      }
      if (!found.length) return stopRefreshing();

      const layer = getOverlay();
      const bounds = visibleBox(field);
      const measure = content.runs ? rangeMeasurer(content.runs) : mirrorMeasurer(field, layer);
      for (const item of found) {
        for (const rect of measure.rects(item.start, item.end)) {
          const middle = rect.top + rect.height / 2;
          if (middle < bounds.top || middle > bounds.bottom || rect.right > bounds.right + 1 || rect.left < bounds.left - 1) continue;
          const line = document.createElement("div");
          line.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.bottom - 2}px;width:${rect.width}px;height:2px;background:var(--pd-mark);border-radius:2px;`;
          layer.append(line);
          marks.push({ ...item, rect, range: measure.range?.(item.start, item.end) });
        }
      }
      measure.done?.();
      drawnState = fieldState();
      startRefreshing();
    }

    function hasCorrections() {
      for (const hunks of checked.values()) if (hunks.length) return true;
      return false;
    }

    function startRefreshing() {
      if (refreshTimer) return;
      // Catches what fires no event: a chat box cleared on send, a layout shift.
      refreshTimer = setInterval(refresh, 500);
      window.addEventListener("scroll", drawNextFrame, true);
      window.addEventListener("resize", drawNextFrame);
    }

    // Redraws only when the field's text, size, position or scrolling changed,
    // so a page left open with underlines costs almost nothing.
    function refresh() {
      if (document.hidden) return;
      if (!field?.isConnected || !sameState(fieldState(), drawnState)) draw();
    }

    // Cheap to read: no walk through the editor's own nodes, only up its ancestors.
    function fieldState() {
      const { top, left, width, height } = field.getBoundingClientRect();
      const visible = visibleBox(field);
      return [
        field.isContentEditable ? field.textContent : field.value,
        top, left, width, height, visible.top, visible.bottom,
        field.scrollTop, field.scrollLeft, field.scrollHeight,
        window.innerWidth, window.innerHeight,
      ];
    }

    const sameState = (a, b) => Boolean(a && b) && a.every((value, index) => value === b[index]);

    // Several scroll events can fire before the next paint; one redraw is enough.
    function drawNextFrame() {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    }

    // A chat box often grows inside a scrolling wrapper; text scrolled out of the
    // wrapper must not be underlined on top of the page.
    function visibleBox(element) {
      let { top, right, bottom, left } = element.getBoundingClientRect();
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY === "visible") continue;
        const box = parent.getBoundingClientRect();
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
      return { top, right, bottom, left };
    }

    function rangeMeasurer(runs) {
      const range = (start, end) => {
        const first = runs.find((run) => start >= run.start && start < run.start + run.node.length);
        const last = runs.find((run) => end > run.start && end <= run.start + run.node.length);
        if (!first || !last) return null;
        const result = document.createRange();
        result.setStart(first.node, start - first.start);
        result.setEnd(last.node, end - last.start);
        return result;
      };
      return { range, rects: (start, end) => [...(range(start, end)?.getClientRects() || [])] };
    }

    // Textareas expose no character positions, so lay the same text out
    // in an invisible copy and measure that.
    function mirrorMeasurer(element, layer) {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const mirror = document.createElement("div");
      for (const property of MIRRORED) mirror.style[property] = style[property];
      const scrollbar = element.offsetWidth - element.clientWidth -
        parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      Object.assign(mirror.style, {
        position: "fixed", visibility: "hidden", boxSizing: "border-box", borderStyle: "solid", overflow: "hidden",
        left: `${box.left}px`, top: `${box.top}px`, width: `${box.width - scrollbar}px`, height: `${box.height}px`,
      });
      mirror.textContent = element.value;
      layer.append(mirror);
      mirror.scrollTop = element.scrollTop;
      mirror.scrollLeft = element.scrollLeft;
      const text = mirror.firstChild;
      return {
        rects(start, end) {
          const range = document.createRange();
          range.setStart(text, start);
          range.setEnd(text, end);
          return [...range.getClientRects()];
        },
        done: () => mirror.remove(),
      };
    }

    function getOverlay() {
      if (overlay?.host.isConnected) return overlay.layer;
      const { host, root } = QuillSuggestionUI.createShadowHost("quill-live-host");
      host.style.cssText = "all:initial;position:fixed;top:0;left:0;z-index:2147483646;pointer-events:none;";
      const layer = document.createElement("div");
      root.append(QuillSuggestionUI.baseResetStyle(), layer);
      document.documentElement.append(host);
      overlay = { host, layer };
      globalThis.quillLiveRoot = root; // for tests; page scripts cannot see it
      return layer;
    }

    function openPopover(mark) {
      const { host, root } = QuillSuggestionUI.createShadowHost("quill-live-popover");
      const left = Math.max(8, Math.min(mark.rect.left, window.innerWidth - 288));
      const top = mark.rect.bottom + 130 > window.innerHeight ? mark.rect.top - 100 : mark.rect.bottom + 8;
      host.style.cssText = `all:initial;position:fixed;z-index:2147483647;left:${left}px;top:${top}px;width:280px;`;

      const box = document.createElement("div");
      box.style.cssText = "background:var(--pd-surface);backdrop-filter:blur(24px) saturate(180%);color:var(--pd-text);border:1px solid var(--pd-border);border-radius:14px;padding:12px;box-shadow:inset 0 1px 0 var(--pd-highlight),0 12px 40px var(--pd-shadow);font:13px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;";
      const change = document.createElement("div");
      const before = document.createElement("s");
      before.textContent = mark.paragraph.slice(mark.hunk.start, mark.hunk.end);
      before.style.color = "var(--pd-faint)";
      const after = document.createElement("strong");
      after.textContent = mark.hunk.replacement;
      after.style.color = "var(--pd-added)";
      change.append(before, " → ", after);

      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:8px;margin-top:10px;";
      row.append(
        popoverButton("Accept", "background:var(--pd-accent);color:var(--pd-on-accent);border:0;font-weight:700;", () => accept(mark)),
        popoverButton("Ignore", "background:transparent;color:var(--pd-muted);border:1px solid var(--pd-border);", () => {
          forget(mark);
          draw();
        })
      );
      box.append(change, row);
      root.append(QuillSuggestionUI.baseResetStyle(), box);
      document.documentElement.append(host);
      popover = host;
    }

    function popoverButton(label, style, action) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.style.cssText = `appearance:none;flex:1;padding:5px 10px;border-radius:9px;cursor:pointer;font-size:12px;${style}`;
      button.addEventListener("mousedown", (event) => event.preventDefault()); // keep the editor focused
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!event.isTrusted) return;
        closePopover();
        action();
      });
      return button;
    }

    function forget(mark) {
      checked.set(mark.paragraph, (checked.get(mark.paragraph) || []).filter((hunk) => hunk !== mark.hunk));
    }

    function accept({ paragraph, hunk, start, end, range }) {
      const original = paragraph.slice(hunk.start, hunk.end);
      const snapshot = field.isContentEditable
        ? range && QuillEditors.createSelectionSnapshot(field, range.toString(), range)
        : { kind: "input", element: field, originalText: original, start, end };

      // Carry the other corrections over to the new text, so it isn't sent again.
      const next = paragraph.slice(0, hunk.start) + hunk.replacement + paragraph.slice(hunk.end);
      const shift = hunk.replacement.length - original.length;
      const rest = (checked.get(paragraph) || [])
        .filter((other) => other !== hunk)
        .map((other) => (other.start > hunk.start ? { ...other, start: other.start + shift, end: other.end + shift } : other));
      remember(next.trim(), rest);

      if (!snapshot || !QuillEditors.applyRefinedText(snapshot, hunk.replacement).ok) {
        checked.delete(next.trim());
        QuillSuggestionUI.showErrorBox("This editor did not accept the correction. Your text was left unchanged.");
      }
      draw();
    }

    function closePopover() {
      popover?.remove();
      popover = null;
    }

    function stopRefreshing() {
      clearInterval(refreshTimer);
      refreshTimer = null;
      cancelAnimationFrame(frame);
      frame = 0;
      drawnState = null;
      window.removeEventListener("scroll", drawNextFrame, true);
      window.removeEventListener("resize", drawNextFrame);
      closePopover();
    }

    function stop() {
      clearTimeout(typingTimer);
      field = null;
      draw();
    }
  }

  return Object.freeze({ listen });
})();
