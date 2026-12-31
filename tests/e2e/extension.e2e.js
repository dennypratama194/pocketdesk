// End-to-end tests: load the unpacked extension in Chromium and drive real pages.
// The Anthropic call is stubbed inside the service worker, so no key or network is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const { chromium } = require("playwright");

const EXTENSION_PATH = path.resolve(__dirname, "../..");

const PAGES = {
  "/managed": `<div style="height:200px;overflow:auto"><div id="field" contenteditable="true" spellcheck="true"><p><br></p></div></div>
    <script>
      field.addEventListener("paste", (event) => {
        event.preventDefault();
        field.innerHTML = event.clipboardData.getData("text/plain").split("\\n").map((line) => "<p>" + (line || "<br>") + "</p>").join("");
        getSelection().selectAllChildren(field.lastChild);
        getSelection().collapseToEnd();
      });
    </script>`,
  "/textarea": `<textarea id="field" rows="4" cols="60">this sentense has a eror</textarea>`,
  "/editable": `<div id="field" contenteditable="true" style="min-height:60px">first line has eror</div>`,
  // A section that only fades in, slowly, once it has been scrolled into view.
  "/reveal": `<div style="height:3000px"></div><div id="late" style="opacity:0;transition:opacity 30s">late</div>
    <script>new IntersectionObserver(([entry]) => { if (entry.isIntersecting) late.style.opacity = 1; }).observe(late)</script>`,
  "/capture": `<style>
      body { margin: 0; }
      .band { height: 800px; }
      #fixed { position: fixed; top: 0; left: 0; width: 12px; height: 12px; background: red; }
    </style>
    <div id="fixed"></div>
    <div class="band" style="background:#ef0000"></div>
    <div class="band" style="background:#00ef00"></div>
    <div class="band" style="background:#0000ef"></div>
    <div class="band" style="background:#efef00"></div>`,
  "/panel": `<style>
      body { margin: 0; height: 100vh; overflow: hidden; }
      nav { position: fixed; inset: 0 auto 0 0; width: 100px; background: #777777; }
      main { position: fixed; inset: 10px 10px 10px 100px; overflow: auto; }
      .band { height: 800px; }
    </style>
    <nav></nav>
    <main><div class="band" style="background:#ef0000"></div><div class="band" style="background:#00ef00"></div><div class="band" style="background:#0000ef"></div></main>`,
  // Ten 2000px bands: red, green, blue, ... so every piece boundary falls inside one.
  "/tall": `<style>body{margin:0}div{height:2000px}</style>${Array.from({ length: 10 }, (_, index) =>
    `<div style="background:${["#ef0000", "#00ef00", "#0000ef"][index % 3]}"></div>`).join("")}`,
  "/fonts": `<a id="link" href="/textarea" style="font:italic 700 20px 'No Such Font', Courier, serif;color:rgb(20,196,122)">some link</a>`,
  "/lines": `<textarea id="field" rows="4" cols="60">one has eror\ntwo is fine</textarea>`,
  "/paragraphs": `<div id="field" contenteditable="true"><p>one has eror</p><p>two is fine</p></div>`,
  "/formatted": `<div id="field" contenteditable="true"><p>please check <a href="https://quill.test/r">this reprot</a> and tell me if it have a <b>big</b> eror</p><p>thank you for you help</p></div>`,
  // The real Lexical, with the commands its plain-text package registers.
  "/lexical": `<div id="field" contenteditable="true"></div>
    <script type="module">
      import * as L from "/lexical.js";
      const editor = L.createEditor({ onError(error) { throw error; } });
      editor.setRootElement(field);
      const command = (type, run) => editor.registerCommand(type, (payload) => {
        payload.preventDefault?.();
        editor.update(() => run(L.$getSelection(), payload));
        return true;
      }, L.COMMAND_PRIORITY_EDITOR);
      command(L.CONTROLLED_TEXT_INSERTION_COMMAND, (selection, text) => selection.insertText(text.data ?? text));
      command(L.PASTE_COMMAND, (selection, event) => selection.insertText(event.clipboardData.getData("text/plain")));
      command(L.KEY_BACKSPACE_COMMAND, (selection) => selection.removeText());
      command(L.SELECT_ALL_COMMAND, () => L.$selectAll());
      editor.update(() => L.$getRoot().append(
        L.$createParagraphNode().append(L.$createTextNode("She really go to the "), L.$createTextNode("big").toggleFormat("bold"), L.$createTextNode(" market")),
        L.$createParagraphNode().append(L.$createTextNode("Bye"))));
      window.ownText = () => editor.getEditorState().read(() => L.$getRoot().getTextContent());
    </script>`,
  // Like Slate: takes text only from "beforeinput", keeps its own copy and redraws later.
  "/slate": `<div id="field" contenteditable="true" data-slate-editor="true"><p>one <b>have</b> eror</p><p>two have too</p></div>
    <script>
      window.ownText = () => window.own;
      field.addEventListener("beforeinput", (event) => {
        const [target] = event.getTargetRanges();
        if (!target || !event.dataTransfer) return;
        event.preventDefault();
        setTimeout(() => {
          const range = document.createRange();
          range.setStart(target.startContainer, target.startOffset);
          range.setEnd(target.endContainer, target.endOffset);
          range.deleteContents();
          range.insertNode(new Text(event.dataTransfer.getData("text/plain")));
          field.normalize();
          window.own = field.innerText;
        }, 40);
      });
    </script>`,
  "/iframe": `<iframe id="frame" width="500" height="200" srcdoc="<textarea id='field'>this sentense has a eror</textarea>"></iframe>`,
};

let context;
let worker;
let extensionDir;

test.before(async () => {
  // Playwright cannot invoke Chrome's toolbar action to grant activeTab.
  // Grant capture access in this temporary copy so the real API can run.
  extensionDir = await fs.mkdtemp(path.join(os.tmpdir(), "quill-e2e-"));
  for (const file of await fs.readdir(EXTENSION_PATH)) {
    if (/\.(js|html|css)$/.test(file) || file === "icons") {
      await fs.cp(path.join(EXTENSION_PATH, file), path.join(extensionDir, file), { recursive: true });
    }
  }
  const manifest = JSON.parse(await fs.readFile(path.join(EXTENSION_PATH, "manifest.json"), "utf8"));
  manifest.host_permissions.push("<all_urls>");
  manifest.permissions.push("scripting");
  await fs.writeFile(path.join(extensionDir, "manifest.json"), JSON.stringify(manifest));
  context = await chromium.launchPersistentContext("", {
    // Extensions need full Chromium; the default headless shell can't load them.
    channel: "chromium",
    headless: true,
    // The real window size: an emulated viewport differs from what captureVisibleTab sees.
    viewport: null,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  // The worker can be reported a moment before its chrome.* functions exist.
  for (let tries = 0; tries < 100 && !(await worker.evaluate(() => Boolean(globalThis.chrome?.tabs))); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const lexical = path.join(path.dirname(require.resolve("lexical")), "Lexical.prod.js");
  await context.route("https://quill.test/lexical.js", (route) => route.fulfill({ path: lexical, contentType: "text/javascript" }));
  await context.route(/^https:\/\/quill\.test\/(?!lexical\.js)/, (route) => {
    const body = PAGES[new URL(route.request().url()).pathname] || "<p>missing</p>";
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><body>${body}</body>` });
  });
});

test.afterEach(async () => {
  await Promise.all(context?.pages().filter((page) => page.url() !== "about:blank").map((page) => page.close()) || []);
});

test.after(async () => {
  await context?.close();
  if (extensionDir) await fs.rm(extensionDir, { recursive: true, force: true });
});

async function stubAnthropic(reply, stopReason = "end_turn") {
  await worker.evaluate(async ({ replyText, stop }) => {
    await chrome.storage.local.set({ anthropicKey: "sk-ant-test-key-0000", requestBudget: null });
    self.__quillCalls = [];
    self.fetch = async (url, init) => {
      self.__quillCalls.push(JSON.parse(init.body));
      const events = [
        { type: "content_block_delta", delta: { type: "text_delta", text: replyText } },
        { type: "message_delta", delta: { stop_reason: stop } },
      ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
      return new Response(events, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
  }, { replyText: reply, stop: stopReason });
}

const apiCalls = () => worker.evaluate(() => self.__quillCalls.length);

async function openPage(name) {
  const page = await context.newPage();
  await page.goto(`https://quill.test/${name}`);
  await page.waitForTimeout(300);
  return page;
}

async function selectAllIn(locator) {
  await locator.click();
  await locator.press("ControlOrMeta+A");
}

async function waitForHost(page, id) {
  await page.waitForFunction((hostId) => {
    const host = document.getElementById(hostId);
    return host && host.getBoundingClientRect().height > 0;
  }, id);
  return page.locator(`#${id}`);
}

// Quill's UI lives in a closed shadow root, so tests click by position like a user.
async function clickPrimaryPill(page) {
  const box = await (await waitForHost(page, "quill-fix-host")).boundingBox();
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
}

// Clicks Accept, or Close when the panel shows a message instead.
async function clickAccept(page) {
  await finishedPanel(page);
  const box = await page.locator("#quill-suggestion-host").boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height - 26);
}

// Waits until the request is over and returns the panel's text. Read through
// DevTools, because nothing on the page can see into the panel.
async function finishedPanel(page) {
  const inside = (node) => [...(node.children || []), ...(node.shadowRoots || [])];
  const find = (node) => (node.attributes?.includes("quill-suggestion-host") ? node : inside(node).map(find).find(Boolean));
  const text = (node) => (node.nodeName === "STYLE" ? "" : (node.nodeValue || "") + inside(node).map(text).join(" "));
  const session = await context.newCDPSession(page);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true });
    const host = find(root);
    if (host && /Accept|Close/.test(text(host))) {
      await session.detach();
      return text(host);
    }
    await page.waitForTimeout(50);
  }
  throw new Error("The request did not finish.");
}

test("loads the Pocketdesk favicon and palette on every extension page", async () => {
  for (const file of ["popup.html", "options.html", "capture.html"]) {
    const page = await context.newPage();
    await page.goto(new URL("/" + file, worker.url()).href);
    const brand = await page.evaluate(async () => {
      const logo = document.querySelector('.brand-logo[alt="Pocketdesk"]');
      const icon = new Image();
      icon.src = document.querySelector('link[rel="icon"]').href;
      await Promise.all([logo?.decode(), icon.decode()]);
      return {
        title: document.title,
        logoWidth: logo?.naturalWidth,
        iconPath: new URL(icon.src).pathname,
        iconWidth: icon.naturalWidth,
        background: getComputedStyle(document.body).backgroundColor,
        accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
      };
    });
    assert.match(brand.title, /^Pocketdesk/);
    if (file !== "capture.html") assert.ok(brand.logoWidth > 128);
    assert.equal(brand.iconPath, "/icons/pocketdesk-32.png");
    assert.equal(brand.iconWidth, 32);
    assert.equal(brand.background, "rgb(18, 18, 18)");
    assert.equal(brand.accent, "#f2f2f2");
    await page.close();
  }
});

test("fixes a textarea and Ctrl+Z restores the original", async () => {
  await stubAnthropic("this sentence has an error");
  const page = await openPage("textarea");
  const field = page.locator("#field");

  await selectAllIn(field);
  await clickPrimaryPill(page);
  await clickAccept(page);
  assert.equal(await apiCalls(), 1);
  const sent = await worker.evaluate(() => self.__quillCalls[0]);
  assert.deepEqual([sent.model, sent.thinking.type], ["claude-sonnet-5-5", "between_tools"]);
  assert.equal(await field.inputValue(), "this sentence has an error");

  await field.press("ControlOrMeta+Z");
  assert.equal(await field.inputValue(), "this sentense has a eror");
  await page.close();
});

test("page scripts cannot trigger a request with the user's key", async () => {
  await stubAnthropic("unused");
  const page = await openPage("textarea");

  const reachedButton = await page.evaluate(async () => {
    const field = document.getElementById("field");
    field.focus();
    field.setSelectionRange(0, field.value.length);
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const host = document.getElementById("quill-fix-host");
    if (host) {
      host.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
      host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, composed: true }));
    }
    return Boolean(host?.shadowRoot);
  });

  await page.waitForTimeout(500);
  assert.equal(reachedButton, false);
  assert.equal(await apiCalls(), 0);
  await page.close();
});

test("keyboard shortcut runs a fix and Enter accepts it", async () => {
  await stubAnthropic("this sentence has an error");
  const page = await openPage("textarea");
  const field = page.locator("#field");
  await selectAllIn(field);

  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    runCommand("quill-fix", tab);
  });
  await finishedPanel(page);
  assert.equal(await apiCalls(), 1);

  await page.keyboard.press("Enter");
  assert.equal(await field.inputValue(), "this sentence has an error");
  await page.close();
});

test("keeps line breaks when replacing contenteditable text", async () => {
  await stubAnthropic("First line has an error.\nSecond line.");
  const page = await openPage("editable");
  const field = page.locator("#field");

  await selectAllIn(field);
  await clickPrimaryPill(page);
  await clickAccept(page);

  const text = await field.evaluate((element) => element.innerText);
  assert.equal(text.replace(/\n+/g, "\n").trim(), "First line has an error.\nSecond line.");
  await page.close();
});

test("refuses to replace text that changed while the model was working", async () => {
  await stubAnthropic("this sentence has an error");
  const page = await openPage("textarea");
  const field = page.locator("#field");

  await selectAllIn(field);
  await clickPrimaryPill(page);
  await waitForHost(page, "quill-suggestion-host");
  await field.evaluate((element) => { element.value = "something else entirely"; });
  await clickAccept(page);

  assert.equal(await field.inputValue(), "something else entirely");
  await page.close();
});

test("a Fix keeps links, bold and paragraphs, and Ctrl+Z takes it back", async () => {
  await stubAnthropic("please check this report and tell me if it has a big error\n\nthank you for your help");
  const page = await openPage("formatted");
  const field = page.locator("#field");
  const original = await field.innerHTML();
  await selectAllIn(field);
  await clickPrimaryPill(page);
  await clickAccept(page);
  await page.waitForFunction(() => !document.getElementById("quill-suggestion-host"));
  assert.equal(await field.innerHTML(), original
    .replace("reprot", "report").replace("have", "has").replace("eror", "error").replace("for you ", "for your "));
  for (let step = 0; step < 4; step += 1) await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await field.innerText(), await page.evaluate((html) => {
    document.getElementById("field").innerHTML = html;
    return document.getElementById("field").innerText;
  }, original));
});

for (const name of ["lines", "paragraphs"]) {
  test(`fixing a triple-clicked line does not join it to the next one (${name})`, async () => {
    await stubAnthropic("one has an error");
    const page = await openPage(name);
    const field = page.locator("#field");
    await (name === "lines" ? field : field.locator("p").first()).click({ clickCount: 3, position: { x: 30, y: 10 } });
    await clickPrimaryPill(page);
    await clickAccept(page);
    const text = await field.evaluate((element) => element.value ?? element.innerText);
    assert.equal(text.replace(/\n+/g, "\n").trim(), "one has an error\ntwo is fine");
    assert.match(await worker.evaluate(() => self.__quillCalls[0].messages[0].content), /<text>\none has eror\n<\/text>/);
  });
}

test("a declined or interrupted reply is never offered as a correction", async () => {
  for (const [stop, message] of [["refusal", /declined/], [null, /cut off/], ["max_tokens", /cut off/]]) {
    await stubAnthropic("this sentence", stop);
    const page = await openPage("textarea");
    await selectAllIn(page.locator("#field"));
    await clickPrimaryPill(page);
    assert.match(await finishedPanel(page), message);
    await clickAccept(page);
    assert.equal(await page.locator("#field").inputValue(), "this sentense has a eror");
    await page.close();
  }
});

test("explains correct text, a lost connection and a missing key", async () => {
  const page = await openPage("textarea");
  const run = async () => {
    await selectAllIn(page.locator("#field"));
    await clickPrimaryPill(page);
    return finishedPanel(page);
  };
  await stubAnthropic("this sentense has a eror");
  assert.match(await run(), /No changes needed/);

  await worker.evaluate(() => { self.fetch = () => Promise.reject(new TypeError("Failed to fetch")); });
  assert.match(await run(), /internet connection/);

  await worker.evaluate(() => chrome.storage.local.remove("anthropicKey"));
  assert.match(await run(), /API key/);
  const box = await page.locator("#quill-suggestion-host").boundingBox();
  const [settings] = await Promise.all([context.waitForEvent("page"), page.mouse.click(box.x + box.width / 2, box.y + box.height - 70)]);
  await settings.waitForFunction(() => document.getElementById("settingsPanel")?.hidden === false);
});

test("Fix, snippets and underlines edit at the right place in Lexical", async () => {
  await worker.evaluate(() => chrome.storage.sync.set({ "snippet:/lex": "nice to meet you" }));
  await stubAnthropic("She goes to the bigger market\n\nBye");
  const page = await openPage("lexical");
  const field = page.locator("#field");
  // Lexical's own copy is what an app sends, so it has to match the screen.
  const texts = () => page.evaluate(() => [document.getElementById("field").innerText, window.ownText()].map((text) => text.replace(/\s+/g, " ").trim()));

  await selectAllIn(field);
  await clickPrimaryPill(page);
  await clickAccept(page);
  await page.waitForFunction(() => !document.getElementById("quill-suggestion-host"));
  assert.deepEqual(await texts(), Array(2).fill("She goes to the bigger market Bye"));
  assert.equal(await field.locator("strong").innerText(), "bigger");

  await page.keyboard.type(" /lex", { delay: 20 });
  await page.waitForTimeout(300);
  assert.deepEqual(await texts(), Array(2).fill("She goes to the bigger market Bye nice to meet you"));

  await stubAnthropic("Bye nice to meet you this sentence");
  await worker.evaluate(() => Promise.all([chrome.storage.sync.set({ liveCheck: true }), chrome.storage.local.set({ liveBudget: null })]));
  await page.keyboard.type(" this sentense", { delay: 20 });
  await page.waitForTimeout(2500);
  const [mark] = await underlines();
  await page.mouse.click(mark.x + mark.width / 2, mark.y - 6);
  const box = await (await waitForHost(page, "quill-live-popover")).boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height - 24);
  await page.waitForTimeout(300);
  assert.deepEqual(await texts(), Array(2).fill("She goes to the bigger market Bye nice to meet you this sentence"));
  await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
});

test("a Fix reaches an editor that keeps its own copy of the text", async () => {
  await stubAnthropic("one has error\n\ntwo has too");
  const page = await openPage("slate");
  await selectAllIn(page.locator("#field"));
  await clickPrimaryPill(page);
  await clickAccept(page);
  await page.waitForFunction(() => !document.getElementById("quill-suggestion-host"));
  assert.equal(await page.evaluate(() => window.ownText()), "one has error\n\ntwo has too");
  assert.equal(await page.locator("#field b").innerText(), "has");
});

test("works inside iframes", async () => {
  await stubAnthropic("this sentence has an error");
  const page = await openPage("iframe");
  const frame = page.frameLocator("#frame");
  const field = frame.locator("#field");

  await selectAllIn(field);
  const pill = await page.frames()[1].waitForSelector("#quill-fix-host", { state: "attached" });
  assert.ok(pill);
  await page.close();
});


test("expands a snippet, and selects its placeholder", async () => {
  await worker.evaluate(() => chrome.storage.sync.set({ "snippet:/upwork1": "Hi,\nI can [change] today." }));
  const page = await openPage("textarea");
  const field = page.locator("#field");
  await field.fill("");
  await field.pressSequentially("/upwork1");
  await page.waitForFunction(() => document.getElementById("field").value.includes("today"));

  await page.keyboard.press("Shift"); // a keyup must not bring up the Fix button
  assert.equal(await page.locator("#quill-fix-host").count(), 0);
  await page.keyboard.type("help");
  assert.equal(await field.inputValue(), "Hi,\nI can help today.");
  await page.close();
});

test("expands a snippet in a contenteditable and Ctrl+Z restores the shortcut", async () => {
  await worker.evaluate(() => chrome.storage.sync.set({ "snippet:/sig": "Best regards" }));
  const page = await openPage("editable");
  const field = page.locator("#field");
  await field.fill("");
  await field.pressSequentially("/sig");
  await page.waitForFunction(() => document.getElementById("field").innerText.includes("Best regards"));
  await field.press("ControlOrMeta+z");
  assert.equal((await field.innerText()).trim(), "/sig");
  await page.close();
});

test("popup lists saved snippets and Add snippet opens a blank card", async () => {
  await worker.evaluate(() => chrome.storage.sync.set({ "snippet:/hello": "Hello there\nsecond line" }));
  const popup = await context.newPage();
  await popup.goto(new URL("/popup.html", worker.url()).href);
  await popup.locator("#snippetsBtn").click();
  const row = popup.locator(".snippet-row", { hasText: "/hello" });
  assert.equal(await row.locator("span").innerText(), "Hello there");

  const [options] = await Promise.all([context.waitForEvent("page"), popup.locator("#addSnippetBtn").click()]);
  await options.waitForFunction(() => document.activeElement?.name === "trigger" && !document.activeElement.value);
});

test("page preparation reveals content and restores the original page state", async () => {
  const page = await openPage("reveal");
  const send = (message) => worker.evaluate(async (payload) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.tabs.sendMessage(tab.id, { ...payload, id: "page-test" }, { frameId: 0 });
  }, message);
  // The capture script is not a static content script: it is absent until the
  // worker injects it.
  const captureLoaded = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => typeof globalThis.pocketdeskCaptureReady === "function",
    });
    return result;
  });
  assert.equal(await captureLoaded(), false);
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await injectPageScript(tab.id, "capture-page.js");
  });
  assert.equal(await captureLoaded(), true);

  await page.evaluate(() => window.scrollTo(0, 120));
  const state = () => page.evaluate(() => ({
    y: window.scrollY,
    scrollbar: document.documentElement.style.scrollbarWidth,
    sheets: document.adoptedStyleSheets.length,
    duration: getComputedStyle(document.getElementById("late")).transitionDuration,
  }));
  const original = await state();
  const plan = await send({ type: "quill-capture-start" });
  assert.ok(plan.height > 3000, JSON.stringify(plan));
  await send({ type: "quill-capture-scroll", y: plan.offsets.at(-1), hideFixed: true });
  assert.equal(await page.locator("#late").evaluate((element) => getComputedStyle(element).opacity), "1");

  await send({ type: "quill-capture-end" });
  assert.deepEqual(await state(), original);
});

async function startCapture(page) {
  const popup = await context.newPage();
  await popup.goto(new URL("/popup.html", worker.url()).href);
  await page.bringToFront();
  await popup.locator("#captureBtn").evaluate((button) => button.click());
  return popup;
}

test("captures and downloads a stitched PNG with the expected dimensions and pixels", async () => {
  const page = await openPage("capture");
  const width = await page.evaluate(() => window.innerWidth * devicePixelRatio);
  // A new page may start at about:blank before its preview URL is committed.
  const waitForPreview = async () => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const preview = context.pages().find((candidate) => candidate.url().includes("/capture.html#"));
      if (preview) return preview;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The capture preview did not open.");
  };
  await startCapture(page);
  const preview = await waitForPreview();
  await preview.waitForFunction(() => document.getElementById("preview")?.naturalHeight > 0);
  const image = await preview.locator("#preview").evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(element, 0, 0);
    const pixel = (x, y) => Array.from(ctx.getImageData(x, Math.round(y * canvas.height / 3200), 1, 1).data);
    return { width: canvas.width, height: canvas.height, bands: [400, 1200, 2000, 2800].map((y) => pixel(30, y)) };
  });
  assert.equal(image.width, width);
  assert.equal(image.height, await page.evaluate(() => 3200 * devicePixelRatio));
  assert.deepEqual(image.bands, [
    [239, 0, 0, 255], [0, 239, 0, 255], [0, 0, 239, 255], [239, 239, 0, 255],
  ]);
  const [download] = await Promise.all([preview.waitForEvent("download"), preview.locator("#download").click()]);
  const png = await fs.readFile(await download.path());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), image.width);
  assert.equal(png.readUInt32BE(20), image.height);
  const [pdfDownload] = await Promise.all([preview.waitForEvent("download"), preview.locator("#downloadPdf").click()]);
  const pdfPath = await pdfDownload.path();
  const pdf = await fs.readFile(pdfPath);
  assert.equal(pdf.subarray(0, 8).toString(), "%PDF-1.4");
  assert.ok(pdf.includes(`/Width ${image.width} /Height ${image.height} `));
  if (process.env.KEEP_PDF) await fs.copyFile(pdfPath, process.env.KEEP_PDF);
  assert.equal(await page.evaluate(() => document.documentElement.style.scrollbarWidth), "");
  assert.equal(await page.locator("#fixed").evaluate((element) => element.style.visibility), "");
});

test("splits a very tall page into pieces with a ZIP and a multi-page PDF", async () => {
  const page = await openPage("tall");
  const viewWidth = await page.evaluate(() => innerWidth);
  await startCapture(page);
  let preview;
  const deadline = Date.now() + 90000;
  while (!preview && Date.now() < deadline) {
    preview = context.pages().find((candidate) => candidate.url().includes("/capture.html#"));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(preview, "The capture preview did not open.");
  await preview.waitForFunction(() => document.querySelectorAll(".piece img").length > 1 &&
    [...document.querySelectorAll(".piece img")].every((image) => image.naturalHeight > 0), null, { timeout: 60000 });
  const pieces = await preview.evaluate(() => [...document.querySelectorAll(".piece img")].map((image) => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixel = (y) => Array.from(ctx.getImageData(10, y, 1, 1).data);
    const column = ctx.getImageData(10, 0, 1, canvas.height).data;
    let gaps = 0;
    for (let y = 0; y < canvas.height; y += 1) if (column[y * 4 + 3] === 0) gaps += 1;
    return { width: canvas.width, height: canvas.height, first: pixel(0), last: pixel(canvas.height - 1), gaps };
  }));
  // Image pixels per CSS pixel, worked out the way the preview does.
  const scale = pieces[0].width / viewWidth;
  const parts = Math.ceil(Math.round(20000 * scale) / 8000);
  assert.equal(pieces.length, parts);
  const total = pieces.reduce((sum, piece) => sum + piece.height, 0);
  assert.equal(total, Math.round(20000 * scale));
  pieces.slice(0, -1).forEach((piece) => assert.equal(piece.height, 8000));
  // The band under each piece's first and last row, from the page's own layout.
  const band = (y) => [[239, 0, 0, 255], [0, 239, 0, 255], [0, 0, 239, 255]][Math.floor(y / scale / 2000) % 3];
  let top = 0;
  for (const piece of pieces) {
    assert.equal(piece.gaps, 0, "blank rows between shots");
    assert.deepEqual(piece.first, band(top));
    assert.deepEqual(piece.last, band(top + piece.height - 1));
    top += piece.height;
  }
  assert.equal(await preview.locator("#download").textContent(), "Download all PNGs (ZIP)");
  const [zipDownload] = await Promise.all([preview.waitForEvent("download"), preview.locator("#download").click()]);
  const zip = await fs.readFile(await zipDownload.path());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt16LE(zip.length - 22 + 10), parts);
  const [pdfDownload] = await Promise.all([preview.waitForEvent("download"), preview.locator("#downloadPdf").click()]);
  const pdf = (await fs.readFile(await pdfDownload.path())).toString("latin1");
  assert.match(pdf, new RegExp(`/Count ${parts} `));
});

test("captures the whole of an app layout that scrolls inside a panel", async () => {
  const page = await openPage("panel");
  const inner = await page.evaluate(() => innerHeight);
  await startCapture(page);
  let preview;
  const deadline = Date.now() + 20000;
  while (!preview && Date.now() < deadline) {
    preview = context.pages().find((candidate) => candidate.url().includes("/capture.html#"));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await preview.waitForFunction(() => document.getElementById("preview")?.naturalHeight > 0);
  const image = await preview.locator("#preview").evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(element, 0, 0);
    const scale = devicePixelRatio;
    const pixel = (x, y) => Array.from(ctx.getImageData(x * scale, y * scale, 1, 1).data);
    return { height: canvas.height / scale, bands: [400, 1200, 2000].map((y) => pixel(300, y + 10)), sidebar: pixel(50, 2000) };
  });
  // 2400px of content plus the 10px margins above and below the panel.
  assert.equal(image.height, 2420, `viewport ${inner}`);
  assert.deepEqual(image.bands, [[239, 0, 0, 255], [0, 239, 0, 255], [0, 0, 239, 255]]);
  assert.deepEqual(image.sidebar, [119, 119, 119, 255]);
});

test("failed screenshot setup restores page state and allows retry", async () => {
  const page = await openPage("capture");
  await page.evaluate(() => window.scrollTo(0, 120));
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const replaceSync = CSSStyleSheet.prototype.replaceSync;
        CSSStyleSheet.prototype.replaceSync = function () {
          CSSStyleSheet.prototype.replaceSync = replaceSync;
          throw new Error("Test stylesheet failure");
        };
      },
    });
  });

  const popup = await startCapture(page);
  await popup.waitForFunction(() => document.getElementById("captureStatus").textContent.includes("Test stylesheet failure"));
  assert.deepEqual(await page.evaluate(() => [window.scrollY, document.documentElement.style.scrollbarWidth]), [120, ""]);

  await popup.locator("#captureBtn").evaluate((button) => button.click());
  await page.waitForFunction(() => document.documentElement.style.scrollbarWidth === "none");
  await popup.bringToFront();
  await popup.waitForFunction(() => document.getElementById("captureStatus").textContent.includes("switched tabs"));
});

test("switching tabs aborts capture and restores scrolling", async () => {
  const page = await openPage("capture");
  await page.evaluate(() => window.scrollTo(0, 120));
  const popup = await startCapture(page);
  await page.waitForFunction(() => document.documentElement.style.scrollbarWidth === "none");
  await popup.bringToFront();
  await popup.waitForFunction(() => document.getElementById("captureStatus").textContent.includes("switched tabs"));
  assert.deepEqual(await page.evaluate(() => [window.scrollY, document.documentElement.style.scrollbarWidth]), [120, ""]);
  assert.ok(context.pages().every((candidate) => !candidate.url().includes("/capture.html#")));
});

test("identifies the font under the pointer without following links, and Esc exits", async () => {
  const page = await openPage("fonts");
  const popup = await context.newPage();
  await popup.goto(new URL("/popup.html", worker.url()).href);
  await page.bringToFront();
  await popup.locator("#fontsBtn").evaluate((button) => button.click());
  const host = page.locator("#quill-font-host");
  await host.waitFor({ state: "attached" });

  await page.locator("#link").click();
  await page.waitForTimeout(300);
  assert.equal(page.url(), "https://quill.test/fonts");
  const card = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => [...globalThis.quillFontRoot.querySelectorAll(".card div")].map((row) => row.textContent),
    });
    return result;
  });
  // The installed family differs by OS alias, so only check the missing one was skipped.
  assert.match(card[0], /^Font: (?!No Such Font)/);
  for (const row of ["Size: 20px", "Weight: 700", "Style: italic", "Color: #14c47a"]) assert.ok(card.includes(row), row);

  await page.keyboard.press("Escape");
  assert.equal(await host.count(), 0);
  // The Exit button works too. It sits in a closed shadow root, so click by position.
  await popup.isClosed() || await popup.close();
  const again = await context.newPage();
  await again.goto(new URL("/popup.html", worker.url()).href);
  await page.bringToFront();
  await again.locator("#fontsBtn").evaluate((button) => button.click());
  await host.waitFor({ state: "attached" });
  await page.mouse.click(await page.evaluate(() => innerWidth) - 33, 27);
  assert.equal(await host.count(), 0);

  await page.locator("#link").click();
  await page.waitForURL("https://quill.test/textarea");
});

test("starting the font inspector twice shows one inspector that exits cleanly", async () => {
  const page = await openPage("fonts");
  const host = page.locator("#quill-font-host");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const popup = await context.newPage();
    await popup.goto(new URL("/popup.html", worker.url()).href);
    await page.bringToFront();
    await popup.locator("#fontsBtn").evaluate((button) => button.click());
    await host.waitFor({ state: "attached" });
    await popup.isClosed() || await popup.close();
  }
  assert.equal(await host.count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await host.count(), 0);
  // No second copy is left behind swallowing clicks.
  await page.locator("#link").click();
  await page.waitForURL("https://quill.test/textarea");
});

test("screenshot and font tools explain why they can't run on Chrome's own pages", async () => {
  const page = await context.newPage();
  await page.goto("chrome://version");
  for (const button of ["#captureBtn", "#fontsBtn"]) {
    const popup = await context.newPage();
    await popup.goto(new URL("/popup.html", worker.url()).href);
    await page.bringToFront();
    await popup.locator(button).evaluate((element) => element.click());
    await popup.waitForFunction(() => !document.getElementById("blockedNotice").hidden);
    assert.equal(await popup.locator("#blockedTitle").innerText(), "Pocketdesk can't run on this page");
    await popup.close();
  }
});

test("capturing the same page twice works both times", async () => {
  const page = await openPage("capture");
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const popup = await startCapture(page);
    await popup.waitForFunction(() => document.getElementById("captureStatus").textContent.includes("Capture complete"), null, { timeout: 20000 });
    await popup.close();
  }
  // A new tab can report about:blank until its preview URL is committed.
  const previews = () => context.pages().filter((candidate) => candidate.url().includes("/capture.html#")).length;
  const deadline = Date.now() + 5000;
  while (previews() < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(previews(), 2);
});

// Reads the underlines from the content script's world; the page cannot see them.
const underlines = () => worker.evaluate(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => [...(globalThis.quillLiveRoot?.querySelectorAll("div > div") || [])].map((line) => {
      const { x, y, width } = line.getBoundingClientRect();
      return { x, y, width };
    }),
  });
  return result;
});

async function typeWithLiveCheck(name) {
  await stubAnthropic("this sentence has a error");
  await worker.evaluate(() => Promise.all([
    chrome.storage.sync.set({ liveCheck: true }),
    chrome.storage.local.set({ liveBudget: null }),
  ]));
  const page = await openPage(name);
  const field = page.locator("#field");
  await field.fill("");
  await field.pressSequentially("this sentense has a error");
  await page.waitForTimeout(2500);
  return { page, field };
}

for (const name of ["textarea", "editable"]) {
  test(`underlines a mistake as you type in a ${name} and applies it on click`, async () => {
    const { page, field } = await typeWithLiveCheck(name);
    const value = () => field.evaluate((element) => element.value ?? element.innerText);
    const marks = await underlines();
    assert.equal(marks.length, 1);
    const sent = await worker.evaluate(() => self.__quillCalls[0]);
    assert.deepEqual([sent.model, sent.thinking.type], ["claude-haiku-5-5", "disabled"]);

    // The underline must sit under the misspelled word, not merely exist.
    await page.mouse.click(marks[0].x + marks[0].width / 2, marks[0].y - 6);
    const box = await (await waitForHost(page, "quill-live-popover")).boundingBox();
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height - 24);
    assert.equal((await value()).trim(), "this sentence has a error");
    await page.waitForTimeout(2000);
    assert.equal(await apiCalls(), 1);
    assert.equal((await underlines()).length, 0);
    await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
    await page.close();
  });
}

// Chat boxes are often cleared by the page on send, which fires no input event.
for (const name of ["textarea", "editable"]) {
  test(`removes underlines when the page empties the ${name} itself`, async () => {
    const { page } = await typeWithLiveCheck(name);
    assert.equal((await underlines()).length, 1);
    await page.evaluate(() => {
      const field = document.getElementById("field");
      if (field.tagName === "TEXTAREA") field.value = "";
      else field.textContent = "";
    });
    await page.waitForTimeout(1200);
    assert.equal((await underlines()).length, 0);
    await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
    await page.close();
  });
}

test("underlines follow the field when the page layout shifts", async () => {
  const { page } = await typeWithLiveCheck("textarea");
  const [before] = await underlines();
  await page.evaluate(() => document.body.insertAdjacentHTML("afterbegin", '<div style="height:120px"></div>'));
  await page.waitForTimeout(1200);
  const [after] = await underlines();
  assert.ok(after, "the underline is still drawn");
  assert.ok(Math.abs(after.y - before.y - 120) < 2, `moved from ${before.y} to ${after.y}`);
  await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
  await page.close();
});

test("typing sends nothing while check-as-you-type is off", async () => {
  await stubAnthropic("unused");
  await worker.evaluate(() => chrome.storage.sync.remove("liveCheck"));
  const page = await openPage("textarea");
  await page.locator("#field").pressSequentially(" and more words");
  await page.waitForTimeout(2500);
  assert.equal(await apiCalls(), 0);
  await page.close();
});

test("checks every paragraph pasted into an editor that writes its own DOM", async () => {
  await stubAnthropic("this sentence has a error");
  await worker.evaluate(() => Promise.all([
    chrome.storage.sync.set({ liveCheck: true }),
    chrome.storage.local.set({ liveBudget: null }),
  ]));
  const page = await openPage("managed");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://quill.test" });
  await page.evaluate(() => navigator.clipboard.writeText("this sentense has a error\n\nthis sentense has a error too\nDenny"));
  await page.locator("#field").click();
  await page.keyboard.press("ControlOrMeta+v");
  await page.waitForTimeout(6000);
  assert.equal(await apiCalls(), 2);
  assert.ok((await underlines()).length >= 2);
  await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
  await page.close();
});

test("the rest of a long paste is checked once the per-minute limit allows it", async () => {
  await stubAnthropic("this sentence has a error");
  await worker.evaluate(() => Promise.all([
    chrome.storage.sync.set({ liveCheck: true }),
    // 19 of the 20 requests are used up, and free again in about four seconds.
    chrome.storage.local.set({ liveBudget: { minute: Array(19).fill(Date.now() - 56000) } }),
  ]));
  const page = await openPage("textarea");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://quill.test" });
  await page.evaluate(() => navigator.clipboard.writeText("this sentense has a error\n".repeat(3).split("\n").map((line, index) => line && `${line} ${index}`).join("\n")));
  await selectAllIn(page.locator("#field"));
  await page.keyboard.press("ControlOrMeta+v");
  await page.waitForTimeout(2300);
  assert.equal(await apiCalls(), 1);
  assert.equal(await page.locator("#quill-suggestion-host").count(), 0, "waiting is not an error");
  await page.waitForTimeout(4500);
  assert.equal(await apiCalls(), 3);
  assert.equal((await underlines()).length >= 3, true);
  await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
});
