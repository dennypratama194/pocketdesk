(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.QuillEditors = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel"]);

  // document.activeElement stops at a shadow host. Walk into open shadow roots
  // so editors built as web components are found too.
  function getDeepActiveElement(doc = globalThis.document) {
    let element = doc?.activeElement || null;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }

  // Chromium only exposes selections inside a shadow root through that root.
  function getSelectionFor(element) {
    const root = element?.getRootNode?.();
    if (root && root.nodeType === 11 && typeof root.getSelection === "function") {
      return root.getSelection();
    }
    return globalThis.getSelection?.() || null;
  }

  function isTextInput(element) {
    if (!element || !element.tagName) return false;
    if (element.tagName === "TEXTAREA") return true;
    if (element.tagName === "INPUT") return TEXT_INPUT_TYPES.has((element.type || "text").toLowerCase());
    return Boolean(element.isContentEditable);
  }

  function createSelectionSnapshot(element, selectedText, range) {
    if (!element || !selectedText) return null;

    if (element.isContentEditable) {
      const snapshotRange = range ? range.cloneRange() : null;
      return {
        kind: "contenteditable",
        element,
        originalText: selectedText,
        range: snapshotRange,
        // Selection#toString() inserts "\n" between block elements (one <p> per
        // line in WhatsApp/Lexical), but Range#toString() only joins text nodes.
        // Compare like with like, or every multi-line selection looks stale.
        rangeText: snapshotRange ? snapshotRange.toString() : null,
      };
    }

    const start = Number.isInteger(element.selectionStart) ? element.selectionStart : 0;
    const end = Number.isInteger(element.selectionEnd) ? element.selectionEnd : start;
    return {
      kind: "input",
      element,
      originalText: selectedText,
      start,
      end,
    };
  }

  // The text nodes a range touches, with the part of each that lies inside it.
  function textParts(range) {
    const root = range.commonAncestorContainer;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
      if (range.intersectsNode(node)) {
        const from = node === range.startContainer ? range.startOffset : 0;
        const to = node === range.endContainer ? range.endOffset : node.length;
        parts.push({ node, from, to, text: node.data.slice(from, to) });
      } else if (parts.length) {
        break;
      }
    }
    return parts;
  }

  // Leaves out whitespace at the edges, such as the line break a triple-click
  // takes in. The reply never includes it, so replacing it would join the text to
  // its neighbor.
  function trimSnapshot(snapshot) {
    const text = snapshot.originalText.trim();
    if (snapshot.kind === "input") {
      const start = snapshot.start + snapshot.originalText.indexOf(text);
      return { ...snapshot, originalText: text, start, end: start + text.length };
    }

    const parts = textParts(snapshot.range).filter((part) => part.text.trim());
    if (!parts.length) return snapshot;
    const first = parts[0];
    const last = parts[parts.length - 1];
    const range = snapshot.range.cloneRange();
    range.setStart(first.node, first.from + first.text.length - first.text.trimStart().length);
    range.setEnd(last.node, last.from + last.text.trimEnd().length);
    return createSelectionSnapshot(snapshot.element, text, range);
  }

  function isSnapshotFresh(snapshot) {
    if (!snapshot || !snapshot.element || snapshot.element.isConnected === false) return false;

    if (snapshot.kind === "input") {
      const value = String(snapshot.element.value ?? "");
      return value.slice(snapshot.start, snapshot.end) === snapshot.originalText;
    }

    if (snapshot.kind === "contenteditable") {
      const range = snapshot.range;
      if (!range) return false;
      try {
        const ancestor = range.commonAncestorContainer;
        const element = snapshot.element;
        const containsRange = ancestor === element || element.contains(ancestor);
        const expected = snapshot.rangeText ?? snapshot.originalText;
        return containsRange && range.toString() === expected;
      } catch (_) {
        return false;
      }
    }

    return false;
  }

  function buildReplacementValue(value, start, end, refined) {
    return String(value).slice(0, start) + refined + String(value).slice(end);
  }

  function setNativeValue(element, value) {
    const prototype = element.tagName === "TEXTAREA"
      ? globalThis.HTMLTextAreaElement?.prototype
      : globalThis.HTMLInputElement?.prototype;
    const descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, "value");

    if (descriptor?.set) {
      descriptor.set.call(element, value);
    } else {
      element.value = value;
    }
  }

  function dispatchInput(element, refined, inputType = "insertText") {
    try {
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        inputType,
        data: refined,
      }));
    } catch (_) {
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  // execCommand goes through the browser's editing pipeline, so the change lands
  // on the undo stack (Ctrl+Z reverts it) and frameworks see a real input event.
  function tryInsertTextCommand(element, start, end, refined) {
    const before = String(element.value);
    try {
      element.focus({ preventScroll: true });
      element.setSelectionRange(start, end);
      if (!document.execCommand("insertText", false, refined)) return false;
    } catch (_) {
      return false;
    }
    return String(element.value) !== before || before.slice(start, end) === refined;
  }

  function applyToInput(snapshot, refined) {
    const element = snapshot.element;
    if (tryInsertTextCommand(element, snapshot.start, snapshot.end, refined)) return true;

    const nextValue = buildReplacementValue(element.value, snapshot.start, snapshot.end, refined);
    setNativeValue(element, nextValue);
    const caret = snapshot.start + refined.length;
    try {
      element.setSelectionRange(caret, caret);
    } catch (_) {
      element.selectionStart = caret;
      element.selectionEnd = caret;
    }
    dispatchInput(element, refined, "insertReplacementText");
    return true;
  }

  function restoreRange(snapshot) {
    const selection = getSelectionFor(snapshot.element);
    if (!selection || !snapshot.range) return false;
    snapshot.element.focus({ preventScroll: true });
    selection.removeAllRanges();
    try {
      selection.addRange(snapshot.range);
    } catch (_) {
      return false;
    }
    // Lexical and Draft.js edit at their own copy of the selection, and the browser
    // reports the new one too late. Twice, because older versions of Lexical ignore
    // the first report after a redraw.
    document.dispatchEvent(new Event("selectionchange"));
    document.dispatchEvent(new Event("selectionchange"));
    return true;
  }

  // Lexical, Draft.js, Slate and CKEditor keep their own copy of the text and
  // change it only on the events a user's edit sends. execCommand sends none of
  // those: the page would show the new text while the editor kept, and sent, the
  // old one.
  function sendEdit(element, range, text) {
    const options = { bubbles: true, cancelable: true };
    const data = new DataTransfer();
    data.setData("text/plain", text);

    let event = null;
    const slate = element.closest('[data-slate-editor="true"]');
    if (element.closest('[data-lexical-editor="true"], .public-DraftEditor-content')) {
      event = text
        ? new ClipboardEvent("paste", { ...options, clipboardData: data })
        : new KeyboardEvent("keydown", { ...options, key: "Backspace", code: "Backspace", keyCode: 8 });
    } else if (slate || element.closest(".ck-editor__editable")) {
      // Slate deletes at its own cursor, not at the range, except for "deleteBy" types.
      const deletion = slate ? "deleteByCut" : "deleteContentBackward";
      event = new InputEvent("beforeinput", {
        ...options,
        ...(text ? { inputType: "insertReplacementText", dataTransfer: data } : { inputType: deletion }),
        targetRanges: [new StaticRange(range)],
      });
    }
    // An editor that takes the edit cancels the event.
    return Boolean(event) && !element.dispatchEvent(event);
  }

  // Chrome swaps a single word in place. When the text has a space it deletes the
  // old words first, and a link or space around them can go too. So the first word
  // is swapped and the rest typed after it, which is still one undo step. A
  // non-breaking space in front of that word doesn't count as a space.
  function insertText(range, text) {
    if (!text) return document.execCommand("delete");
    const inPlace = !range.collapsed && range.startContainer === range.endContainer && text.match(/^ *\S+/);
    if (!inPlace) return document.execCommand("insertText", false, text);
    const [word] = inPlace;
    const rest = text.slice(word.length);
    return document.execCommand("insertText", false, word.replace(/ /g, "\u00a0")) &&
      (!rest || document.execCommand("insertText", false, rest));
  }

  // Raw "\n" inside a text node collapses to a space in normal HTML, so line
  // breaks become <br> elements.
  function buildTextFragment(text) {
    const fragment = document.createDocumentFragment();
    String(text).split("\n").forEach((line, index) => {
      if (index > 0) fragment.appendChild(document.createElement("br"));
      if (line) fragment.appendChild(document.createTextNode(line));
    });
    return fragment;
  }

  function applyToContentEditable(snapshot, refined) {
    if (!restoreRange(snapshot)) return false;
    const element = snapshot.element;

    if (sendEdit(element, snapshot.range, refined)) return true;

    try {
      if (insertText(snapshot.range, refined)) return true;
    } catch (_) {}

    const selection = getSelectionFor(element);
    if (!selection || selection.rangeCount === 0) return false;

    try {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const fragment = buildTextFragment(refined);
      const lastNode = fragment.lastChild;
      range.insertNode(fragment);
      if (lastNode) range.setStartAfter(lastNode);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      dispatchInput(element, refined, "insertReplacementText");
      return true;
    } catch (_) {
      return false;
    }
  }

  function applyRefinedText(snapshot, refined) {
    if (!isSnapshotFresh(snapshot)) {
      return { ok: false, reason: "stale" };
    }

    const ok = snapshot.kind === "input"
      ? applyToInput(snapshot, refined)
      : applyToContentEditable(snapshot, refined);

    return ok ? { ok: true } : { ok: false, reason: "unsupported" };
  }

  const plainSpaces = (text) => text.replace(/\u00a0/g, " ");
  const withoutSpaces = (text) => text.replace(/\s/g, "");

  // Where each character of `original` sits in the page's text nodes, or null if
  // the two don't match. Selection#toString() adds line breaks between blocks,
  // which have no place, and leaves out whitespace that isn't shown, which here
  // belongs to the space before it.
  function findPlaces(original, parts) {
    const places = [];
    let at = 0;
    for (const part of parts) {
      for (let offset = 0; offset < part.text.length; offset += 1) {
        const char = part.text[offset];
        const space = /\s/.test(char);
        while (space ? original[at] === "\n" && char !== "\n" : /\s/.test(original[at] ?? "")) at += 1;
        const previous = places[at - 1];
        if (space && !/\s/.test(original[at] ?? "")) {
          if (previous?.part === part && /\s/.test(original[at - 1])) previous.end = offset + 1;
          continue;
        }
        if (!space && original[at] !== char) return null;
        places[at] = { part, offset, end: offset + 1 };
        at += 1;
      }
    }
    return at < original.length ? null : places;
  }

  // One change per text node, so the links, bold, images and paragraphs around
  // the words stay as they are. Null when a line break changed or the page's text
  // can't be matched.
  function findChanges({ originalText, range }, refined) {
    const original = plainSpaces(originalText);
    const edits = QuillDiff.buildEdits(original, plainSpaces(refined));
    if (!edits || edits.some((edit) => (original.slice(edit.start, edit.end) + edit.replacement).includes("\n"))) return null;
    const parts = textParts(range).map((part) => ({ ...part, edits: [] }));
    const places = findPlaces(original, parts);
    if (!places) return null;

    for (const { start, end, replacement } of edits) {
      const covered = places.slice(start, end).filter(Boolean);
      if (covered.length) {
        const first = covered[0];
        const last = covered[covered.length - 1];
        const index = parts.indexOf(first.part);
        parts.slice(index, parts.indexOf(last.part) + 1).forEach((part, order) => part.edits.push({
          from: order ? 0 : first.offset,
          to: part === last.part ? last.end : part.text.length,
          text: order ? "" : replacement,
        }));
      } else {
        // After the character before it, or at the start of a line before the next one.
        const place = places[start - 1] || places.slice(start).find(Boolean);
        const from = place === places[start - 1] ? place.end : place.offset;
        place.part.edits.push({ from, to: from, text: replacement });
      }
    }

    const changes = [];
    for (const { node, from, text, edits: own } of parts) {
      // Locked items such as mentions are not editable.
      if (!own.length || !node.parentElement?.isContentEditable) continue;
      // Edits in the same text go in together, as one undo step. Not in a link,
      // where Chrome types past the end, or across a line break, which would
      // start a new paragraph.
      const link = node.parentElement.closest("a");
      const groups = [];
      for (const edit of own) {
        const group = groups[groups.length - 1];
        if (group && !link && !text.slice(group[group.length - 1].to, edit.from).includes("\n")) group.push(edit);
        else groups.push([edit]);
      }
      for (const group of groups) {
        const start = group[0].from;
        let end = start;
        let after = "";
        for (const edit of group) {
          after += text.slice(end, edit.from) + edit.text;
          end = edit.to;
        }
        const before = text.slice(start, end);
        if (before !== after) changes.push({ node, start: from + start, end: from + end, before, after });
      }
    }
    return changes;
  }

  // Editors redraw a moment after a change, and the next one has to wait for that.
  async function waitForChange(element, shown) {
    for (let tries = 0; tries < 30; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (element.textContent !== shown) return true;
    }
    return false;
  }

  // Applies a Fix or Rewrite. One line of plain text is replaced in one step;
  // anything else changes only the words that differ.
  async function applySuggestion(snapshot, refined) {
    if (snapshot.kind === "input" || !isSnapshotFresh(snapshot)) return applyRefinedText(snapshot, refined);
    const { startContainer, endContainer } = snapshot.range;
    const plainLine = startContainer === endContainer && !startContainer.parentElement?.closest("a") &&
      !snapshot.originalText.includes("\n");
    const changes = plainLine ? null : findChanges(snapshot, refined);
    if (!changes) return applyRefinedText(snapshot, refined);

    const { element } = snapshot;
    const rangeIn = (node, start, end) => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      return { element, range };
    };
    const { endContainer: lastNode, endOffset } = snapshot.range;
    const rest = lastNode.length - endOffset;

    // Last to first, so what is still to come keeps its place.
    for (let index = changes.length - 1; index >= 0; index -= 1) {
      const { node, start, before, after } = changes[index];
      // Chrome tidies the spaces around an edit, so some may be gone already.
      const end = Math.min(changes[index].end, node.length);
      if (start >= end && !after) continue;
      const shown = element.textContent;
      const applied = node.isConnected && withoutSpaces(node.data.slice(start, end)) === withoutSpaces(before) &&
        applyToContentEditable(rangeIn(node, start, end), after) && await waitForChange(element, shown);
      if (!applied && (before + after).trim()) {
        return { ok: false, reason: index === changes.length - 1 ? "unsupported" : "partial" };
      }
    }
    if (lastNode.isConnected && lastNode.length >= rest) {
      restoreRange(rangeIn(lastNode, lastNode.length - rest, lastNode.length - rest));
    }
    return { ok: true };
  }

  return Object.freeze({
    getDeepActiveElement,
    getSelectionFor,
    isTextInput,
    createSelectionSnapshot,
    trimSnapshot,
    isSnapshotFresh,
    buildReplacementValue,
    applyRefinedText,
    applySuggestion,
  });
});

