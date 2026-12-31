const apiKeyInput = document.getElementById("apiKeyInput");
const saveBtn = document.getElementById("saveBtn");
const statusEl = document.getElementById("status");
const savedKeyRow = document.getElementById("savedKeyRow");
const savedKeyMask = document.getElementById("savedKeyMask");
const removeKeyBtn = document.getElementById("removeKeyBtn");
const modelSelect = document.getElementById("modelSelect");
const liveModelSelect = document.getElementById("liveModelSelect");
const defaultModeSelect = document.getElementById("defaultModeSelect");
const disableToggle = document.getElementById("disableSiteToggle");
const hostLabel = document.getElementById("hostLabel");
const settingsStatus = document.getElementById("settingsStatus");
const liveToggle = document.getElementById("liveCheckToggle");

let currentHostname = "";

initialize().catch((error) => {
  flashStatus(statusEl, error?.message || "Could not load Pocketdesk settings.", "error");
});

async function initialize() {
  populateModels();

  const [savedKey, syncSettings] = await Promise.all([
    QuillKeyStore.getKey(),
    chrome.storage.sync.get(["model", "liveModel", "defaultMode", "liveCheck"]),
  ]);

  showSavedKey(savedKey);
  showPanel(location.hash === "#settings" ? "settings" : "grammar");
  liveToggle.checked = syncSettings.liveCheck === true;

  const normalizedModel = QuillConfig.normalizeModel(syncSettings.model);
  modelSelect.value = normalizedModel;
  liveModelSelect.value = QuillConfig.normalizeLiveModel(syncSettings.liveModel);
  defaultModeSelect.value = QuillConfig.normalizeMode(syncSettings.defaultMode);

  if (syncSettings.model && syncSettings.model !== normalizedModel) {
    await chrome.storage.sync.set({ model: normalizedModel });
  }

  loadCurrentSite();
}

function populateModels() {
  for (const select of [modelSelect, liveModelSelect]) {
    select.textContent = "";
    for (const model of QuillConfig.MODELS) {
      const option = document.createElement("option");
      option.value = model.id;
      // "(recommended)" is about Fix and Rewrite, not about checking as you type.
      option.textContent = select === liveModelSelect ? model.label.replace(" (recommended)", "") : model.label;
      option.title = model.description;
      select.appendChild(option);
    }
  }
}

// The saved key is never put back into the input; only a masked preview is shown.
function showSavedKey(key) {
  savedKeyRow.classList.toggle("visible", Boolean(key));
  document.getElementById("noKeyHint").hidden = Boolean(key);
  savedKeyMask.textContent = key ? QuillKeyStore.maskKey(key) : "";
  apiKeyInput.value = "";
  apiKeyInput.placeholder = key ? "Paste a new key to replace it" : "sk-ant-...";
  saveBtn.textContent = key ? "Replace Key" : "Save Key";
}

function loadCurrentSite() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const url = tabs[0]?.url || "";
    try {
      currentHostname = new URL(url).hostname;
    } catch (_) {
      currentHostname = "";
    }

    if (!currentHostname || /^(chrome|chrome-extension|edge|about):/.test(url)) {
      hostLabel.textContent = "this site";
      disableToggle.disabled = true;
      return;
    }

    hostLabel.textContent = currentHostname;

    chrome.storage.sync.get("disabledSites", ({ disabledSites }) => {
      const sites = Array.isArray(disabledSites) ? disabledSites : [];
      disableToggle.checked = sites.includes(currentHostname);
    });
  });
}

function flashStatus(element, message, kind) {
  element.className = "status " + (kind || "success");
  element.textContent = message;
  clearTimeout(element._flashTimer);
  if (kind !== "error") {
    element._flashTimer = setTimeout(() => {
      element.className = "status";
      element.textContent = "";
    }, 1800);
  }
}

// Snippets, Color, Grammar and Settings expand a panel under the tiles; only one is open at a time.
const PANELS = { snippets: "snippetsBtn", color: "pickColorBtn", grammar: "grammarBtn", settings: "settingsBtn" };

function showPanel(name) {
  for (const [panel, buttonId] of Object.entries(PANELS)) {
    document.getElementById(panel + "Panel").hidden = panel !== name;
    document.getElementById(buttonId).setAttribute("aria-expanded", String(panel === name));
  }
}

document.getElementById("pickColorBtn").addEventListener("click", () => showPanel("color"));
for (const name of ["snippets", "grammar", "settings"]) {
  document.getElementById(PANELS[name]).addEventListener("click", () => {
    showPanel(document.getElementById(name + "Panel").hidden ? name : null);
  });
}

async function listSnippets() {
  const snippets = QuillSnippets.fromStorage(await chrome.storage.sync.get(null));
  const rows = [...snippets].sort(([a], [b]) => a.localeCompare(b)).map(([trigger, body]) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "snippet-row";
    const shortcut = document.createElement("code");
    shortcut.textContent = trigger;
    const preview = document.createElement("span");
    preview.textContent = body.trim().split("\n")[0];
    row.append(shortcut, preview);
    row.addEventListener("click", async () => {
      const status = document.getElementById("snippetStatus");
      try {
        await navigator.clipboard.writeText(body);
        flashStatus(status, "Copied " + trigger, "success");
      } catch (_) {
        flashStatus(status, "Could not copy. Try again.", "error");
      }
    });
    return row;
  });
  document.getElementById("snippetList").replaceChildren(...rows);
  document.getElementById("noSnippetsHint").hidden = rows.length > 0;
  document.getElementById("snippetCopyHint").hidden = rows.length === 0;
  document.getElementById("editSnippetsBtn").hidden = rows.length === 0;
}

listSnippets();
document.getElementById("addSnippetBtn").addEventListener("click", () =>
  chrome.tabs.create({ url: chrome.runtime.getURL("options.html#new") }));
document.getElementById("editSnippetsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());

// Says why the page's script did not answer. Chrome may hide the address of
// its own pages, so a missing one counts as restricted.
async function showBlocked(tab) {
  const url = tab?.url || "";
  let title = "Pocketdesk can't run on this page";
  let text = "Chrome doesn't let extensions run on its own pages, such as settings and new tabs, or on the Web Store. Open any website and try again.";
  if (/^(https?|file):[^?#]*\.pdf([?#]|$)/i.test(url)) {
    text = "Chrome's PDF viewer doesn't let Pocketdesk read the page. Open a website and try again.";
  } else if (url.startsWith("file:") && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    title = "Pocketdesk can't open local files yet";
    text = "Turn on \"Allow access to file URLs\" for Pocketdesk in chrome://extensions, then refresh this page.";
  } else if (/^(https?|file):/.test(url) && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url)) {
    title = "Refresh this page";
    text = "Pocketdesk couldn't reach this page. Refresh it and try again.";
  }
  document.getElementById("blockedTitle").textContent = title;
  document.getElementById("blockedText").textContent = text;
  document.getElementById("blockedNotice").hidden = false;
}

document.getElementById("captureBtn").addEventListener("click", async (event) => {
  const captureStatus = document.getElementById("captureStatus");
  const button = event.currentTarget;
  button.disabled = true;
  document.getElementById("blockedNotice").hidden = true;
  captureStatus.className = "status success";
  captureStatus.textContent = "Capturing… stay on this tab.";
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("No active tab to capture.");
    const result = await chrome.runtime.sendMessage({ type: "quill-capture", tabId: tab.id });
    if (result?.error) throw new Error(result.error);
    flashStatus(captureStatus, "Capture complete.", "success");
  } catch (error) {
    if (error.message === "no-page-script") {
      captureStatus.className = "status";
      await showBlocked(tab);
    } else {
      flashStatus(captureStatus, error.message, "error");
    }
  } finally {
    button.disabled = false;
  }
});

document.getElementById("fontsBtn").addEventListener("click", async () => {
  document.getElementById("blockedNotice").hidden = true;
  document.getElementById("captureStatus").className = "status";
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const result = await chrome.runtime.sendMessage({ type: "quill-fonts", tabId: tab?.id });
    if (result?.error) throw new Error(result.error);
    window.close();
  } catch (_) {
    await showBlocked(tab);
  }
});

saveBtn.addEventListener("click", async () => {
  const key = apiKeyInput.value.trim();

  if (!key.startsWith("sk-ant-")) {
    flashStatus(statusEl, "That doesn't look like an Anthropic key. It should start with sk-ant-.", "error");
    return;
  }

  try {
    await QuillKeyStore.saveKey(key);
    showSavedKey(key);
    flashStatus(statusEl, "✅ Key saved on this device.");
  } catch (error) {
    flashStatus(statusEl, "Could not save the API key: " + error.message, "error");
  }
});

removeKeyBtn.addEventListener("click", async () => {
  try {
    await QuillKeyStore.removeKey();
    showSavedKey(null);
    flashStatus(statusEl, "✅ Key removed from this device.");
  } catch (error) {
    flashStatus(statusEl, "Could not remove the API key: " + error.message, "error");
  }
});

modelSelect.addEventListener("change", async () => {
  const model = QuillConfig.normalizeModel(modelSelect.value);
  await chrome.storage.sync.set({ model });
  flashStatus(settingsStatus, "✅ Model updated.");
});

defaultModeSelect.addEventListener("change", async () => {
  const defaultMode = QuillConfig.normalizeMode(defaultModeSelect.value);
  await chrome.storage.sync.set({ defaultMode });
  flashStatus(settingsStatus, "✅ Default mode updated.");
});

liveModelSelect.addEventListener("change", async () => {
  await chrome.storage.sync.set({ liveModel: QuillConfig.normalizeLiveModel(liveModelSelect.value) });
  flashStatus(settingsStatus, "✅ Model updated.");
});

liveToggle.addEventListener("change", async () => {
  await chrome.storage.sync.set({ liveCheck: liveToggle.checked });
  flashStatus(settingsStatus, liveToggle.checked ? "✅ Checking as you type." : "✅ Checking as you type is off.");
});

disableToggle.addEventListener("change", () => {
  if (!currentHostname) return;

  chrome.storage.sync.get("disabledSites", ({ disabledSites }) => {
    const sites = new Set(Array.isArray(disabledSites) ? disabledSites : []);
    if (disableToggle.checked) {
      sites.add(currentHostname);
    } else {
      sites.delete(currentHostname);
    }

    chrome.storage.sync.set({ disabledSites: [...sites] }, () => {
      flashStatus(
        settingsStatus,
        disableToggle.checked
          ? `✅ Disabled on ${currentHostname}.`
          : `✅ Re-enabled on ${currentHostname}.`
      );
    });
  });
});

