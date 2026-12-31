const {
  DEFAULT_MODEL,
  DEFAULT_MODE,
  MAX_SELECTION_CHARS,
  normalizeModel,
  normalizeLiveModel,
  normalizeMode,
} = QuillConfig;

let fixButtonHost = null;
let lastSelectionSnapshot = null;
let lastSelectionRect = null;
let siteDisabled = false;
let currentModel = DEFAULT_MODEL;
let liveModel = normalizeLiveModel();
let defaultMode = DEFAULT_MODE;
let activeRequest = null;
let pointerDownInQuillUI = false;

initializeSettings();

// Every listener ignores synthetic events (isTrusted === false). Otherwise any
// page could script a selection and a click and spend the user's API credits.

// Remember whether a click started on Pocketdesk's own UI so the matching mouseup
// doesn't re-show the Fix button after Dismiss/Accept removed the box.
document.addEventListener("mousedown", (event) => {
  if (!event.isTrusted) return;
  pointerDownInQuillUI = isQuillUIEvent(event);
}, true);
document.addEventListener("mouseup", handleSelection, true);
document.addEventListener("keyup", handleSelection, true);
document.addEventListener("keydown", (event) => {
  if (!event.isTrusted) return;
  if (event.key === "Escape") {
    removeFixButton();
    if (activeRequest) activeRequest.cancel();
    QuillSuggestionUI.removeSuggestion();
  }
}, true);

const isSnippetPlaceholder = QuillSnippetInput.listen(() => siteDisabled);

QuillLiveCheck.listen(
  () => siteDisabled,
  (text) => createApiRequest({ text, mode: "grammar", model: liveModel, live: true, onChunk() {} }).promise
);

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "quill-command") runKeyboardCommand(message.mode);
});

function runKeyboardCommand(mode) {
  // The shortcut is sent to every frame; only the focused one acts.
  if (siteDisabled || activeRequest || !document.hasFocus()) return;

  const selection = readActiveSelection();
  if (!selection || !selection.text.trim()) return;

  const snapshot = QuillEditors.createSelectionSnapshot(selection.element, selection.text, selection.range);
  if (!snapshot) return;

  removeFixButton();
  checkGrammar(snapshot, normalizeMode(mode), { anchorRect: selection.rect, fromKeyboard: true });
}

// Popup settings are per top-level site, so frames use the tab's hostname.
function siteHostname() {
  if (window === window.top) return window.location.hostname;
  const origins = window.location.ancestorOrigins;
  if (origins && origins.length) {
    try {
      return new URL(origins[origins.length - 1]).hostname;
    } catch (_) {}
  }
  return window.location.hostname;
}

function initializeSettings() {
  if (!chrome?.storage?.sync) return;

  QuillPageSettings.ready(({ disabledSites, model, liveModel: storedLiveModel, defaultMode: storedMode }) => {
    liveModel = normalizeLiveModel(storedLiveModel);
    const sites = Array.isArray(disabledSites) ? disabledSites : [];
    siteDisabled = sites.includes(siteHostname());
    currentModel = normalizeModel(model);
    defaultMode = normalizeMode(storedMode);
  });

  QuillPageSettings.onChange((changes) => {
    if (changes.disabledSites) {
      const sites = Array.isArray(changes.disabledSites.newValue)
        ? changes.disabledSites.newValue
        : [];
      siteDisabled = sites.includes(siteHostname());
      if (siteDisabled) {
        removeFixButton();
        if (activeRequest) activeRequest.cancel();
        QuillSuggestionUI.removeSuggestion();
      }
    }

    if (changes.model) currentModel = normalizeModel(changes.model.newValue);
    if (changes.liveModel) liveModel = normalizeLiveModel(changes.liveModel.newValue);
    if (changes.defaultMode) defaultMode = normalizeMode(changes.defaultMode.newValue);
  });
}

function isQuillUIEvent(event) {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
  return path.some((node) => node && (node === fixButtonHost || QuillSuggestionUI.owns(node)));
}

function handleSelection(event) {
  if (!event?.isTrusted) return;
  if (event.type === "mouseup" && pointerDownInQuillUI) {
    pointerDownInQuillUI = false;
    return;
  }
  // Escape is handled on keydown; its keyup must not bring the button back.
  if (event.type === "keyup" && event.key === "Escape") return;
  if (siteDisabled || activeRequest) return;

  const selection = readActiveSelection();
  // A snippet's [placeholder] is selected to be typed over, not to be fixed.
  if (!selection || selection.text.trim().length <= 5 || isSnippetPlaceholder(selection.text)) {
    removeFixButton();
    return;
  }

  lastSelectionSnapshot = QuillEditors.createSelectionSnapshot(
    selection.element,
    selection.text,
    selection.range
  );

  if (!lastSelectionSnapshot) {
    removeFixButton();
    return;
  }

  lastSelectionRect = selection.rect;
  showFixButton(selection.rect);
}

function readActiveSelection() {
  const element = QuillEditors.getDeepActiveElement(document);
  if (!QuillEditors.isTextInput(element)) return null;

  if (element.isContentEditable) {
    const selection = QuillEditors.getSelectionFor(element);
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

    const range = selection.getRangeAt(0);
    const ancestor = range.commonAncestorContainer;
    if (!(ancestor === element || element.contains(ancestor))) return null;

    const text = selection.toString();
    if (!text) return null;

    const rect = range.getBoundingClientRect();
    return {
      element,
      text,
      range,
      rect: normalizeRect(rect, element.getBoundingClientRect()),
    };
  }

  const start = Number.isInteger(element.selectionStart) ? element.selectionStart : 0;
  const end = Number.isInteger(element.selectionEnd) ? element.selectionEnd : start;
  if (end <= start) return null;

  const text = element.value.slice(start, end);
  if (!text) return null;

  return {
    element,
    text,
    range: null,
    rect: element.getBoundingClientRect(),
  };
}

function normalizeRect(primary, fallback) {
  if (primary && (primary.width > 0 || primary.height > 0)) return primary;
  return fallback;
}

function showFixButton(rect) {
  removeFixButton();
  if (!rect) return;

  const { host, root } = QuillSuggestionUI.createShadowHost("quill-fix-host");
  host.style.position = "fixed";
  host.style.zIndex = "2147483647";

  root.appendChild(QuillSuggestionUI.baseResetStyle());

  const container = document.createElement("div");
  container.style.cssText = `
    display:flex;
    gap:6px;
    align-items:center;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  `;

  const grammarPill = makePill("✦ Fix", "grammar", defaultMode === "grammar");
  const rewritePill = makePill("✨ Rewrite", "rewrite", defaultMode === "rewrite");

  if (defaultMode === "rewrite") {
    container.append(rewritePill, grammarPill);
  } else {
    container.append(grammarPill, rewritePill);
  }

  root.appendChild(container);
  document.documentElement.appendChild(host);
  fixButtonHost = host;

  const desiredTop = rect.top - 44;
  host.style.top = `${desiredTop >= 8 ? desiredTop : Math.min(window.innerHeight - 44, rect.bottom + 8)}px`;
  host.style.left = `${Math.max(8, rect.left)}px`;

  const hostRect = host.getBoundingClientRect();
  if (hostRect.right > window.innerWidth - 8) {
    host.style.left = `${Math.max(8, window.innerWidth - hostRect.width - 8)}px`;
  }

  setTimeout(() => document.addEventListener("mousedown", removeFixButtonOnOutsideClick, true), 0);
  window.addEventListener("scroll", removeFixButton, true);
  window.addEventListener("resize", removeFixButton, true);
}

function makePill(label, mode, primary) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-label", mode === "rewrite" ? "Rewrite selected text" : "Fix grammar in selected text");
  button.style.cssText = primary
    ? `
      appearance:none;border:0;background:var(--pd-accent);color:var(--pd-on-accent);
      padding:6px 14px;border-radius:20px;font-size:12px;font-weight:700;
      cursor:pointer;box-shadow:0 2px 12px var(--pd-shadow);white-space:nowrap;
    `
    : `
      appearance:none;background:var(--pd-surface);backdrop-filter:blur(24px) saturate(180%);color:var(--pd-accent);
      padding:6px 14px;border-radius:20px;font-size:12px;font-weight:700;
      cursor:pointer;border:1px solid var(--pd-pill-border);
      box-shadow:0 2px 12px var(--pd-shadow);white-space:nowrap;
    `;

  // mousedown is cancelled so the editor keeps its selection; the action runs on
  // click so Enter and Space work too.
  button.addEventListener("mousedown", (event) => {
    event.stopPropagation();
    event.preventDefault();
  });

  button.addEventListener("mouseup", (event) => {
    event.stopPropagation();
    event.preventDefault();
  });

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    if (!event.isTrusted) return;
    const snapshot = lastSelectionSnapshot;
    const anchorRect = lastSelectionRect;
    removeFixButton();
    if (snapshot) checkGrammar(snapshot, mode, { anchorRect });
  });

  return button;
}

function removeFixButtonOnOutsideClick(event) {
  if (fixButtonHost && !fixButtonHost.contains(event.target)) removeFixButton();
}

function removeFixButton() {
  if (fixButtonHost) {
    fixButtonHost.remove();
    fixButtonHost = null;
  }
  document.removeEventListener("mousedown", removeFixButtonOnOutsideClick, true);
  window.removeEventListener("scroll", removeFixButton, true);
  window.removeEventListener("resize", removeFixButton, true);
}

async function checkGrammar(snapshot, mode = DEFAULT_MODE, { anchorRect = null, fromKeyboard = false } = {}) {
  if (activeRequest) return;
  QuillSuggestionUI.setReturnFocus(fromKeyboard ? snapshot.element : null);

  if (!chrome?.runtime?.connect) {
    QuillSuggestionUI.showErrorBox(CONTEXT_LOST_MESSAGE, "context-lost");
    return;
  }

  if (!QuillEditors.isSnapshotFresh(snapshot)) {
    QuillSuggestionUI.showErrorBox("The selected text changed. Select it again before running Pocketdesk.");
    return;
  }

  if (snapshot.originalText.length > MAX_SELECTION_CHARS) {
    QuillSuggestionUI.showErrorBox(`Selection is too long. Please keep it under ${MAX_SELECTION_CHARS.toLocaleString()} characters.`);
    return;
  }
  snapshot = QuillEditors.trimSnapshot(snapshot);
  const text = snapshot.originalText;

  let streamingText = "";
  const loading = QuillSuggestionUI.showLoadingBox(mode, () => {
    if (activeRequest) activeRequest.cancel();
  }, anchorRect);

  try {
    activeRequest = createApiRequest({
      text,
      mode,
      model: currentModel,
      onChunk(chunk) {
        streamingText += chunk;
        if (loading.preview) {
          loading.preview.style.display = "block";
          loading.preview.textContent = streamingText;
        }
      },
    });

    const refined = await activeRequest.promise;
    // Editors store some spaces as non-breaking; the reply has ordinary ones.
    if (refined.replace(/\u00a0/g, " ") === text.replace(/\u00a0/g, " ")) {
      QuillSuggestionUI.showNoChangesBox();
      return;
    }
    QuillSuggestionUI.showSuggestionBox(text, refined, async () => {
      const result = await QuillEditors.applySuggestion(snapshot, refined);
      if (!result.ok && result.reason === "stale") {
        QuillSuggestionUI.showErrorBox("The text changed while Pocketdesk was working. Nothing was replaced. Select the text again.");
        return false;
      }
      if (result.reason === "partial") {
        QuillSuggestionUI.showErrorBox("This editor accepted only some of the changes. Check your text, or undo them.");
        return false;
      }
      if (!result.ok) {
        QuillSuggestionUI.showErrorBox("This editor did not accept the replacement safely. Your original text was left unchanged.");
        return false;
      }
      lastSelectionSnapshot = null;
      QuillSuggestionUI.setReturnFocus(null);
      return true;
    }, mode, { anchorRect, focusAccept: fromKeyboard });
  } catch (error) {
    if (error?.code === "cancelled") {
      QuillSuggestionUI.removeSuggestion();
    } else {
      QuillSuggestionUI.showErrorBox(error?.message || "Something went wrong. Please try again.", error?.code);
    }
  } finally {
    activeRequest = null;
  }
}

const CONTEXT_LOST_MESSAGE = "Pocketdesk was updated or reloaded. Refresh this page to keep using it.";

function contextLostError() {
  const error = new Error(CONTEXT_LOST_MESSAGE);
  error.code = "context-lost";
  return error;
}

function createApiRequest({ text, mode, model, live = false, onChunk }) {
  const requestId = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  let port;
  let settled = false;
  let rejectPromise;

  const promise = new Promise((resolve, reject) => {
    rejectPromise = reject;

    try {
      port = chrome.runtime.connect({ name: "quill-api" });
    } catch (_) {
      reject(contextLostError());
      return;
    }

    port.onMessage.addListener((message) => {
      if (!message || message.requestId !== requestId || settled) return;

      if (message.type === "chunk") {
        onChunk(message.text || "");
        return;
      }

      if (message.type === "done") {
        settled = true;
        resolve(message.text || "");
        safeDisconnect(port);
        return;
      }

      if (message.type === "cancelled") {
        settled = true;
        const error = new Error("Cancelled");
        error.code = "cancelled";
        reject(error);
        safeDisconnect(port);
        return;
      }

      if (message.type === "error") {
        settled = true;
        const error = new Error(message.message || "Anthropic request failed.");
        error.code = message.code || "api_error";
        error.retryAfterMs = message.retryAfterMs;
        reject(error);
        safeDisconnect(port);
      }
    });

    port.onDisconnect.addListener(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Pocketdesk lost connection to the extension. Refresh the page and try again."));
    });

    port.postMessage({
      type: "check",
      requestId,
      text,
      mode: normalizeMode(mode),
      model: normalizeModel(model),
      live,
    });
  });

  return {
    promise,
    cancel() {
      if (settled) return;
      settled = true;
      try {
        port?.postMessage({ type: "cancel", requestId });
      } catch (_) {}
      safeDisconnect(port);
      const error = new Error("Cancelled");
      error.code = "cancelled";
      rejectPromise?.(error);
    },
  };
}

function safeDisconnect(port) {
  try {
    port?.disconnect();
  } catch (_) {}
}
