// Each result is kept in memory until its preview collects it or it expires.
const captureResults = new Map();
const captureResultLifetime = 60000;
let capturing = false;

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // The popup's settings can also be open in a tab, as popup.html#settings.
  const fromPopup = sender.url?.split("#")[0] === chrome.runtime.getURL("popup.html");
  if (message?.type === "quill-capture" && fromPopup) {
    captureFullPage(message.tabId).then(() => reply({}), (error) => reply({ error: error.message }));
    return true;
  }
  if (message?.type === "quill-fonts" && fromPopup) {
    startFontInspector(message.tabId).then(() => reply({}), (error) => reply({ error: error.message }));
    return true;
  }

  const id = message?.id;
  if (typeof id !== "string" || sender.url !== chrome.runtime.getURL("capture.html#" + id)) return;
  const result = captureResults.get(id);
  if (message.type === "quill-capture-result") {
    reply(result ? { ...result.page, count: result.shots.length } : null);
  }
  if (message.type === "quill-capture-shot") {
    const shot = Number.isInteger(message.index) ? result?.shots[message.index] : null;
    reply(shot || null);
    if (shot && message.index === result.shots.length - 1) discardCapture(id);
  }
});

// The screenshot and font tools load into a page only when the user starts
// them from the popup, which grants activeTab for that tab. Chrome refuses on
// its own pages, the Web Store, and files without file-URL access.
async function injectPageScript(tabId, file) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: [file] });
  } catch (error) {
    const blocked = new Error(error?.message || "Pocketdesk can't run on this page.");
    blocked.code = "blocked";
    throw blocked;
  }
}

async function startFontInspector(tabId) {
  if (!Number.isInteger(tabId)) throw new Error("No active tab.");
  await injectPageScript(tabId, "font-inspect.js");
  await chrome.tabs.sendMessage(tabId, { type: "quill-fonts-start" }, { frameId: 0 });
}

function discardCapture(id) {
  clearTimeout(captureResults.get(id)?.timer);
  captureResults.delete(id);
}

async function captureFullPage(tabId) {
  if (capturing) throw new Error("A capture is already running.");
  capturing = true;
  try {
    if (!Number.isInteger(tabId)) throw new Error("No active tab to capture.");
    const tab = await chrome.tabs.get(tabId);
    const id = crypto.randomUUID();
    const send = async (message) => {
      const result = await chrome.tabs.sendMessage(tab.id, { ...message, id }, { frameId: 0 });
      if (!result || result.error) throw new Error(result?.error || "The page stopped responding.");
      return result;
    };

    let interrupted = false;
    const onActivated = (info) => {
      if (info.windowId === tab.windowId && info.tabId !== tab.id) interrupted = true;
    };
    const onUpdated = (id, changes) => {
      if (id === tab.id && changes.status === "loading") interrupted = true;
    };
    const checkTab = async () => {
      const [current] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      if (interrupted || current?.id !== tab.id) {
        throw new Error("Capture stopped because you switched tabs or the page changed.");
      }
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);

    let page;
    const shots = [];
    try {
      await checkTab();
      try {
        await injectPageScript(tab.id, "capture-page.js");
        page = await send({ type: "quill-capture-start" });
      } catch (error) {
        if (error.code === "blocked") throw new Error("no-page-script");
        if (/Receiving end does not exist|Could not establish connection/.test(error.message)) {
          // The popup turns this into an explanation for the tab's address.
          throw new Error("no-page-script");
        }
        throw error;
      }
      for (const [index, offset] of page.offsets.entries()) {
        await checkTab();
        const { y, viewHeight, viewWidth } = await send({ type: "quill-capture-scroll", y: offset, hideFixed: index > 0 });
        if (viewHeight !== page.viewHeight || viewWidth !== page.viewWidth) {
          throw new Error("The window changed size during capture. Try again once it settles.");
        }
        if (Math.abs(y - offset) > 1) throw new Error("The page moved during capture. Try again once it settles.");
        // Leave enough time between calls for Chrome's capture rate limit.
        await new Promise((resolve) => setTimeout(resolve, 350));
        await checkTab();
        const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        await checkTab();
        shots.push({ y, url });
      }
    } finally {
      await send({ type: "quill-capture-end" }).catch(() => {});
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }

    const timer = setTimeout(() => discardCapture(id), captureResultLifetime);
    captureResults.set(id, { page, shots, timer });
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL("capture.html#" + id), windowId: tab.windowId, index: tab.index + 1 });
    } catch (error) {
      discardCapture(id);
      throw error;
    }
  } finally {
    capturing = false;
  }
}
