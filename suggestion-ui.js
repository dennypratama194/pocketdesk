const QuillSuggestionUI = (() => {
  let suggestionHost = null;
  let returnFocusTo = null;

  function showLoadingBox(mode = QuillConfig.DEFAULT_MODE, onCancel, anchorRect = null) {
    removeSuggestion();
    const { host, root, box } = createSuggestionShell(anchorRect);
    box.appendChild(makeLabel());

    const message = document.createElement("div");
    message.style.cssText = "color:var(--pd-text);font-size:13px;display:flex;align-items:center;";

    const text = document.createElement("span");
    text.textContent = mode === "rewrite" ? "✨ Rewriting your text" : "✨ Checking your grammar";
    message.appendChild(text);

    const dots = document.createElement("span");
    dots.className = "quill-dots";
    dots.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
    message.appendChild(dots);
    box.appendChild(message);

    const preview = document.createElement("div");
    preview.style.cssText = `
      display:none;background:var(--pd-well);border-radius:10px;padding:10px;margin-top:10px;
      line-height:1.7;font-size:13px;white-space:pre-wrap;max-height:180px;overflow-y:auto;
    `;
    box.appendChild(preview);

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = "Cancel";
    cancelButton.style.cssText = secondaryButtonStyle("margin-top:10px;width:100%;");
    cancelButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.isTrusted) return;
      onCancel?.();
    });
    box.appendChild(cancelButton);

    root.appendChild(loadingAnimationStyle());
    suggestionHost = host;
    return { preview };
  }

  // What the user can do about an error, by its code.
  const ERROR_ACTIONS = {
    "context-lost": ["↻ Refresh page", () => location.reload()],
    missing_key: ["Open settings", () => chrome.runtime.sendMessage({ type: "quill-open-settings" })],
  };

  function showErrorBox(message, code) {
    showMessageBox(`❌ ${message}`, "color:var(--pd-error);border-color:var(--pd-error-border);", ERROR_ACTIONS[code]);
  }

  function showNoChangesBox() {
    showMessageBox("✓ No changes needed.");
  }

  function showMessageBox(message, style = "", action = null) {
    const anchorRect = suggestionHost?._quillAnchorRect || null;
    removeSuggestion();
    const { host, box } = createSuggestionShell(anchorRect);
    box.appendChild(makeLabel());

    const text = document.createElement("div");
    text.style.cssText = `font-size:13px;${style}`;
    text.textContent = message;
    box.appendChild(text);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "✕ Close";
    closeButton.style.cssText = secondaryButtonStyle(`margin-top:10px;width:100%;${style}`);
    closeButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.isTrusted) return;
      removeSuggestion();
    });
    if (action) {
      const [label, run] = action;
      const actionButton = document.createElement("button");
      actionButton.type = "button";
      actionButton.textContent = label;
      actionButton.style.cssText = secondaryButtonStyle("margin-top:10px;width:100%;");
      actionButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.isTrusted) return;
        run();
      });
      box.appendChild(actionButton);
    }
    box.appendChild(closeButton);

    suggestionHost = host;
    if (returnFocusTo) closeButton.focus({ preventScroll: true });
  }

  function showSuggestionBox(original, refined, onAccept, mode = QuillConfig.DEFAULT_MODE, { anchorRect = null, focusAccept = false } = {}) {
    removeSuggestion();
    const { host, box } = createSuggestionShell(anchorRect);
    box.appendChild(makeLabel());

    const diffLabel = document.createElement("div");
    diffLabel.style.cssText = `
      font-size:10px;color:var(--pd-muted);margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px;
    `;
    diffLabel.textContent = mode === "rewrite"
      ? "Rewritten (green = added · struck = removed)"
      : "Suggested (green = added · struck = removed)";
    box.appendChild(diffLabel);

    const diff = document.createElement("div");
    diff.style.cssText = `
      background:var(--pd-well);border-radius:10px;padding:10px;margin-bottom:10px;line-height:1.7;
      font-size:13px;max-height:min(45vh,400px);overflow-y:auto;overscroll-behavior:contain;
    `;
    diff.innerHTML = QuillDiff.buildDiffHTML(original, refined);
    box.appendChild(diff);

    const buttonRow = document.createElement("div");
    buttonRow.style.cssText = "display:flex;gap:8px;";

    const acceptButton = document.createElement("button");
    acceptButton.type = "button";
    acceptButton.textContent = "✅ Accept";
    acceptButton.style.cssText = `
      appearance:none;background:var(--pd-accent);color:var(--pd-on-accent);border:0;border-radius:9px;
      padding:6px 14px;cursor:pointer;font-weight:700;font-size:12px;flex:1;
    `;

    acceptButton.addEventListener("mousedown", (event) => {
      event.stopPropagation();
      event.preventDefault();
    });
    acceptButton.addEventListener("click", async (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (!event.isTrusted) return;
      acceptButton.disabled = true;
      // onAccept shows an error box itself when the replacement is refused.
      if (await onAccept() !== false) removeSuggestion();
    });

    const dismissButton = document.createElement("button");
    dismissButton.type = "button";
    dismissButton.textContent = "✕ Dismiss";
    dismissButton.style.cssText = secondaryButtonStyle("flex:1;");
    dismissButton.addEventListener("mousedown", (event) => {
      event.stopPropagation();
      event.preventDefault();
    });
    dismissButton.addEventListener("click", (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (!event.isTrusted) return;
      removeSuggestion();
    });

    buttonRow.append(acceptButton, dismissButton);
    box.appendChild(buttonRow);
    suggestionHost = host;
    if (focusAccept) acceptButton.focus({ preventScroll: true });
  }

  const SUGGESTION_MIN_SPACE = 220;

  // Places the box next to the selected text when there is room above or below
  // it, and falls back to the bottom-right corner otherwise.
  function suggestionPlacement(anchorRect) {
    const width = Math.min(380, window.innerWidth - 32);
    const fallback = { css: "bottom:24px;right:24px;", maxHeight: window.innerHeight - 48 };
    if (!anchorRect) return fallback;

    const left = Math.min(Math.max(8, anchorRect.left), Math.max(8, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - anchorRect.bottom - 16;
    const spaceAbove = anchorRect.top - 16;

    if (spaceBelow >= SUGGESTION_MIN_SPACE) {
      return { css: `top:${anchorRect.bottom + 8}px;left:${left}px;`, maxHeight: spaceBelow };
    }
    if (spaceAbove >= SUGGESTION_MIN_SPACE) {
      return { css: `bottom:${window.innerHeight - anchorRect.top + 8}px;left:${left}px;`, maxHeight: spaceAbove };
    }
    return fallback;
  }

  function createSuggestionShell(anchorRect = null) {
    const { host, root } = createShadowHost("quill-suggestion-host");
    const placement = suggestionPlacement(anchorRect);
    host.style.cssText = `
      all:initial;position:fixed;z-index:2147483647;${placement.css}
      width:min(380px,calc(100vw - 32px));max-height:${placement.maxHeight}px;
    `;
    host._quillAnchorRect = anchorRect;

    root.appendChild(baseResetStyle());

    const box = document.createElement("div");
    box.style.cssText = `
      box-sizing:border-box;background:var(--pd-surface);backdrop-filter:blur(24px) saturate(180%);color:var(--pd-text);border:1px solid var(--pd-border);
      border-radius:16px;padding:14px 16px;font-size:13px;width:100%;max-height:${placement.maxHeight}px;
      overflow-y:auto;box-shadow:inset 0 1px 0 var(--pd-highlight),0 12px 40px var(--pd-shadow);
      font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;line-height:1.6;
    `;

    root.appendChild(box);
    document.documentElement.appendChild(host);
    return { host, root, box };
  }

  // Closed shadow roots keep page scripts from reaching Pocketdesk's buttons.
  function createShadowHost(id) {
    const host = document.createElement("div");
    host.id = id;
    host.style.all = "initial";
    const root = host.attachShadow({ mode: "closed" });
    return { host, root };
  }

  function baseResetStyle() {
    const style = document.createElement("style");
    // The one place the on-page panels' colors are defined. Text needs 4.5:1 even
    // over a white page, which shows through the surface.
    style.textContent = `
      :host{--pd-surface:rgba(28,28,32,.9);--pd-border:rgba(255,255,255,.14);--pd-highlight:rgba(255,255,255,.12);--pd-well:rgba(255,255,255,.07);--pd-pill-border:rgba(255,255,255,.3);--pd-error-border:rgba(255,150,158,.4);--pd-shadow:rgba(0,0,0,.4);--pd-added-bg:rgba(20,196,122,0.18);--pd-accent:#f2f2f2;--pd-text:#ededed;--pd-muted:#ababab;--pd-on-accent:#121212;--pd-error:#ff969e;--pd-faint:#adb4bd;--pd-added:#4ae3a0;--pd-mark:#ff5a67}
      *,*::before,*::after{box-sizing:border-box}
      button{font-family:inherit}
      button:focus-visible{outline:2px solid var(--pd-text);outline-offset:2px}
    `;
    return style;
  }

  function loadingAnimationStyle() {
    const style = document.createElement("style");
    style.textContent = `
      @keyframes quillDotPulse{0%,80%,100%{opacity:.2;transform:translateY(0)}40%{opacity:1;transform:translateY(-2px)}}
      .quill-dots{display:inline-flex;gap:4px;margin-left:6px;align-items:center}
      .quill-dots span{width:5px;height:5px;background:var(--pd-accent);border-radius:50%;animation:quillDotPulse 1.2s ease-in-out infinite}
      .quill-dots span:nth-child(2){animation-delay:.15s}.quill-dots span:nth-child(3){animation-delay:.3s}
    `;
    return style;
  }

  function secondaryButtonStyle(extra = "") {
    return `
      appearance:none;background:transparent;color:var(--pd-muted);border:1px solid var(--pd-border);
      border-radius:9px;padding:6px 14px;cursor:pointer;font-size:12px;${extra}
    `;
  }

  function makeLabel() {
    const label = document.createElement("div");
    label.style.cssText = `
      font-size:11px;color:var(--pd-accent);margin-bottom:8px;font-weight:700;letter-spacing:.5px;
    `;
    label.textContent = "Pocketdesk";
    return label;
  }

  function removeSuggestion() {
    if (!suggestionHost) return;
    const hadFocus = document.activeElement === suggestionHost;
    suggestionHost.remove();
    suggestionHost = null;
    // Keyboard users go back to the editor instead of losing focus to <body>.
    if (hadFocus && returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
  }


  return Object.freeze({
    showLoadingBox,
    showErrorBox,
    showNoChangesBox,
    showSuggestionBox,
    removeSuggestion,
    createShadowHost,
    baseResetStyle,
    owns(node) { return node === suggestionHost; },
    isOpen() { return Boolean(suggestionHost); },
    setReturnFocus(element) { returnFocusTo = element; },
  });
})();
