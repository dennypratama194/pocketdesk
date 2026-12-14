// Resource benchmark for the Pocketdesk extension.
//
//   node tests/perf/bench.js --baseline <dir> [--suite scale,scenarios,counts]
//                            [--tabs 1,10,25,50] [--reps 3] [--out results.json]
//
// Compares three browsers: no extension, the extension in --baseline <dir> (an
// older copy of this folder) and the extension in this folder. Runs are
// interleaved and repeated so slow drift on the machine hits every variant alike.
//
// scale     N tabs on N different sites (own renderer each), every page with
//           three iframes: per-tab JS heap after GC, script time while loading,
//           CPU and memory of every Chromium process, CPU while idle.
// scenarios One tab: scrolling, typing, and a page left open with a
//           check-as-you-type underline showing. Main-thread time from CDP.
// counts    Same pages with tests/perf/shim-content.js loaded before the
//           content scripts: listeners, timers, storage calls and storage
//           events seen by each frame. Only counts come from these runs.
//
// Headless Chromium does not throttle hidden tabs the way a visible browser
// does, so idle numbers are an upper bound for background tabs.
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, index, all) => {
  if (arg.startsWith("--")) pairs.push([arg.slice(2), all[index + 1]?.startsWith("--") ? "true" : all[index + 1] ?? "true"]);
  return pairs;
}, []));
const SUITES = (args.suite || "scale,scenarios,counts").split(",");
const TAB_COUNTS = (args.tabs || "1,10,25,50").split(",").map(Number);
const REPS = Number(args.reps || 3);
const IDLE_MS = Number(args.idle || 15000);
const LIVE_IDLE_MS = Number(args["live-idle"] || 30000);
const OUT = args.out ? path.resolve(args.out) : null;
const VARIANTS = [
  { name: "none", dir: null },
  ...(args.baseline ? [{ name: "baseline", dir: path.resolve(args.baseline) }] : []),
  { name: "current", dir: ROOT },
];
const EXTENSIONS = VARIANTS.filter((variant) => variant.dir);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LOREM = "Pocketdesk keeps the writing tools in one place. This paragraph is here so the page has a realistic amount of text to lay out, scroll and select. ";
const PAGE = (host) => `<!doctype html><html><head><title>${host}</title>
  <style>body{font:16px/1.6 Georgia,serif;max-width:760px;margin:24px auto;padding:0 16px}iframe{display:block;width:100%;height:120px;border:1px solid #ccc;margin:16px 0}</style></head><body>
  <h1>Article on ${host}</h1>
  ${Array.from({ length: 40 }, (_, i) => `<p>${LOREM.repeat(3)}</p>${i % 13 === 5 ? `<iframe src="/frame?${i}"></iframe>` : ""}`).join("\n")}
  <textarea id="ta" rows="6" cols="70" spellcheck="true">Some text</textarea>
  <div id="ce" contenteditable="true" spellcheck="true" style="min-height:80px;border:1px solid #ccc">Some text</div>
  </body></html>`;
const FRAME = `<!doctype html><body style="margin:8px;font:13px sans-serif"><p>Embedded frame: ${LOREM}</p></body>`;
const LIVE = (kind) => `<!doctype html><body style="font:16px/1.6 sans-serif;margin:24px">
  <p>${LOREM}</p>
  ${kind === "textarea"
    ? `<textarea id="field" rows="4" cols="60" spellcheck="true"></textarea>`
    : `<div id="field" contenteditable="true" spellcheck="true" style="min-height:60px;border:1px solid #ccc"></div>`}
  ${Array.from({ length: 20 }, () => `<p>${LOREM}</p>`).join("")}</body>`;

async function prepare(variant, { shim }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `pd-bench-${variant.name}-`));
  for (const file of await fs.readdir(variant.dir)) {
    if (/\.(js|html|css)$/.test(file) || file === "icons") {
      await fs.cp(path.join(variant.dir, file), path.join(dir, file), { recursive: true });
    }
  }
  const manifest = JSON.parse(await fs.readFile(path.join(variant.dir, "manifest.json"), "utf8"));
  if (shim) {
    // Counting runs read each frame's counters with chrome.scripting.
    manifest.host_permissions = [...(manifest.host_permissions || []), "<all_urls>"];
    manifest.permissions = [...new Set([...(manifest.permissions || []), "scripting"])];
    await fs.copyFile(path.join(__dirname, "shim-content.js"), path.join(dir, "bench-shim.js"));
    await fs.copyFile(path.join(__dirname, "shim-worker.js"), path.join(dir, "bench-worker-shim.js"));
    manifest.content_scripts[0].js.unshift("bench-shim.js");
    const background = await fs.readFile(path.join(dir, "background.js"), "utf8");
    await fs.writeFile(path.join(dir, "background.js"), `importScripts("bench-worker-shim.js");\n${background}`);
  }
  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  return dir;
}

async function launch(variant, { shim = false } = {}) {
  const extensionDir = variant.dir ? await prepare(variant, { shim }) : null;
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pd-bench-profile-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    viewport: { width: 1280, height: 800 },
    args: extensionDir ? [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`] : [],
  });
  let worker = null;
  if (extensionDir) worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await context.route(/^https:\/\/[a-z0-9-]+\.test\//, (route) => {
    const url = new URL(route.request().url());
    const body = url.pathname === "/frame" ? FRAME
      : url.pathname.startsWith("/live-") ? LIVE(url.pathname.slice(6))
      : PAGE(url.hostname);
    return route.fulfill({ contentType: "text/html", body });
  });
  const close = async () => {
    await context.close();
    await fs.rm(userDataDir, { recursive: true, force: true });
    if (extensionDir) await fs.rm(extensionDir, { recursive: true, force: true });
  };
  return { context, worker, userDataDir, close };
}

// ---- process accounting (macOS and Linux ps) ----
function parseCpu(text) {
  // [[dd-]hh:]mm:ss.ss
  const [days, rest] = text.includes("-") ? text.split("-") : [0, text];
  return rest.split(":").reduce((total, part) => total * 60 + Number(part), 0) + Number(days) * 86400;
}
function processTree(userDataDir) {
  const rows = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,rss=,time=,command="], { maxBuffer: 64 << 20 })
    .toString().trim().split("\n").map((line) => {
      const [pid, ppid, rss, time, ...command] = line.trim().split(/\s+/);
      return { pid: Number(pid), ppid: Number(ppid), rssKb: Number(rss), cpu: parseCpu(time), command: command.join(" ") };
    });
  const root = rows.find((row) => row.command.includes(`--user-data-dir=${userDataDir}`) && !row.command.includes("--type="));
  if (!root) return [];
  const tree = [root];
  for (let index = 0; index < tree.length; index += 1) {
    for (const row of rows) if (row.ppid === tree[index].pid) tree.push(row);
  }
  return tree.map((row) => ({ ...row, type: /--type=([a-z-]+)/.exec(row.command)?.[1] || "browser" }));
}
const summarizeProcesses = (tree) => ({
  count: tree.length,
  renderers: tree.filter((row) => row.type === "renderer").length,
  rssMb: +(tree.reduce((sum, row) => sum + row.rssKb, 0) / 1024).toFixed(1),
  rendererRssMb: +(tree.filter((row) => row.type === "renderer").reduce((sum, row) => sum + row.rssKb, 0) / 1024).toFixed(1),
  cpuS: +tree.reduce((sum, row) => sum + row.cpu, 0).toFixed(2),
});

// ---- per-tab CDP metrics ----
async function openTab(context, url) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto(url, { waitUntil: "load" });
  return { page, cdp };
}
async function metrics(cdp, { gc = false } = {}) {
  if (gc) {
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
  }
  const { metrics: list } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(list.map(({ name, value }) => [name, value]));
}
const MS = (seconds) => +(seconds * 1000).toFixed(2);
const delta = (after, before, key) => after[key] - before[key];

// ---- suites ----
async function scaleRun(variant, tabs) {
  const browser = await launch(variant);
  try {
    const before = summarizeProcesses(processTree(browser.userDataDir));
    const loadStart = Date.now();
    const opened = [];
    for (let index = 0; index < tabs; index += 1) opened.push(await openTab(browser.context, `https://site-${index}.test/`));
    const loadMs = Date.now() - loadStart;
    await sleep(3000); // document_idle scripts and their first storage reads
    const loaded = await Promise.all(opened.map(({ cdp }) => metrics(cdp, { gc: true })));
    const settled = summarizeProcesses(processTree(browser.userDataDir));
    await sleep(IDLE_MS);
    const idle = await Promise.all(opened.map(({ cdp }) => metrics(cdp)));
    const after = summarizeProcesses(processTree(browser.userDataDir));
    const sum = (list, key) => list.reduce((total, item) => total + item[key], 0);
    return {
      variant: variant.name,
      tabs,
      loadMs,
      perTab: {
        heapMb: +(sum(loaded, "JSHeapUsedSize") / tabs / 1048576).toFixed(3),
        listeners: +(sum(loaded, "JSEventListeners") / tabs).toFixed(1),
        nodes: +(sum(loaded, "Nodes") / tabs).toFixed(1),
        loadScriptMs: +(MS(sum(loaded, "ScriptDuration")) / tabs).toFixed(2),
        loadTaskMs: +(MS(sum(loaded, "TaskDuration")) / tabs).toFixed(2),
      },
      idle: {
        seconds: IDLE_MS / 1000,
        scriptMsAllTabs: MS(idle.reduce((total, item, index) => total + delta(item, loaded[index], "ScriptDuration"), 0)),
        taskMsAllTabs: MS(idle.reduce((total, item, index) => total + delta(item, loaded[index], "TaskDuration"), 0)),
        processCpuS: +(after.cpuS - settled.cpuS).toFixed(2),
      },
      processes: { start: before, settled, after },
    };
  } finally {
    await browser.close();
  }
}

async function stubAnthropic(worker, reply) {
  await worker.evaluate(async (text) => {
    await chrome.storage.local.set({ anthropicKey: "sk-ant-bench-0000", requestBudget: null, liveBudget: null });
    self.__benchCalls = 0;
    self.fetch = async () => {
      self.__benchCalls += 1;
      const body = [
        { type: "content_block_delta", delta: { type: "text_delta", text } },
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
      ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
  }, reply);
}

async function scenarioRun(variant, scenario) {
  const browser = await launch(variant);
  const { context, worker } = browser;
  try {
    if (scenario === "scroll") {
      const { page, cdp } = await openTab(context, "https://scroll.test/");
      await sleep(1500);
      const start = await metrics(cdp);
      await page.mouse.move(400, 400);
      for (let step = 0; step < 120; step += 1) {
        await page.mouse.wheel(0, step < 60 ? 120 : -120);
        await sleep(16);
      }
      await sleep(500);
      const end = await metrics(cdp);
      return { scriptMs: MS(delta(end, start, "ScriptDuration")), taskMs: MS(delta(end, start, "TaskDuration")) };
    }
    if (scenario === "typing") {
      const { page, cdp } = await openTab(context, "https://typing.test/");
      await sleep(1500);
      await page.locator("#ta").click();
      const start = await metrics(cdp);
      await page.keyboard.type("the quick brown fox jumps over the lazy dog ".repeat(5), { delay: 5 });
      await sleep(500);
      const end = await metrics(cdp);
      return { keys: 220, scriptMs: MS(delta(end, start, "ScriptDuration")), taskMs: MS(delta(end, start, "TaskDuration")) };
    }
    if (scenario.startsWith("live-")) {
      // A visible underline, then the tab is left alone.
      const kind = scenario.slice(5);
      if (!worker) return null;
      await stubAnthropic(worker, "this sentence has a error");
      await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: true }));
      const { page, cdp } = await openTab(context, `https://live.test/live-${kind}`);
      await sleep(1000);
      await page.locator("#field").click();
      await page.keyboard.type("this sentense has a error");
      await sleep(3500);
      const calls = await worker.evaluate(() => self.__benchCalls);
      const drawn = await page.evaluate(() => Boolean(document.getElementById("quill-live-host")));
      const start = await metrics(cdp);
      await sleep(LIVE_IDLE_MS);
      const end = await metrics(cdp);
      return {
        seconds: LIVE_IDLE_MS / 1000,
        apiCalls: calls,
        overlay: drawn,
        scriptMs: MS(delta(end, start, "ScriptDuration")),
        taskMs: MS(delta(end, start, "TaskDuration")),
        layouts: delta(end, start, "LayoutCount"),
        layoutMs: MS(delta(end, start, "LayoutDuration")),
        styleRecalcs: delta(end, start, "RecalcStyleCount"),
        styleMs: MS(delta(end, start, "RecalcStyleDuration")),
      };
    }
    throw new Error(`Unknown scenario ${scenario}`);
  } finally {
    await browser.close();
  }
}

// Reads every frame's shim counters.
async function readCounters(worker, page) {
  return worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => JSON.parse(JSON.stringify(globalThis.__pdBench || null)),
    });
    return results.map(({ result }) => result);
  }, page.url());
}
const add = (into, from) => {
  for (const [key, value] of Object.entries(from || {})) {
    if (typeof value === "number") into[key] = +((into[key] || 0) + value).toFixed(3);
    else if (value && typeof value === "object") add((into[key] ||= {}), value);
  }
  return into;
};

async function countsRun(variant) {
  const browser = await launch(variant, { shim: true });
  const { context, worker } = browser;
  try {
    const result = {};
    // Load: what each frame registers and reads just by being open.
    const tabs = [];
    for (let index = 0; index < 5; index += 1) tabs.push(await openTab(context, `https://count-${index}.test/`));
    await sleep(2500);
    const frames = await readCounters(worker, tabs[0].page);
    result.framesPerPage = frames.length;
    result.perTopFrame = frames.find((frame) => frame?.top);
    result.perSubframe = frames.find((frame) => frame && !frame.top);

    // Writes the worker makes to storage.local on every API request (the
    // request budget). Do they reach the content scripts in other tabs?
    const snapshot = async () => {
      const all = [];
      for (const { page } of tabs) all.push(...await readCounters(worker, page));
      return all;
    };
    const beforeWrites = await snapshot();
    await worker.evaluate(async () => {
      for (let index = 0; index < 5; index += 1) {
        await chrome.storage.local.set({ requestBudget: { minute: [Date.now()], day: "bench", dayCount: index } });
      }
      await chrome.storage.local.set({ colorHistory: ["#123456"] });
    });
    await sleep(1000);
    const afterWrites = await snapshot();
    const localInvocations = (list) => list.reduce((sum, frame) => sum + (frame?.storageEvents.invocations.local || 0), 0);
    result.localWrites = {
      writes: 6,
      frames: afterWrites.length,
      listenerInvocations: localInvocations(afterWrites) - localInvocations(beforeWrites),
    };
    // A sync write (a setting change) must still reach every frame.
    const syncInvocations = (list) => list.reduce((sum, frame) => sum + (frame?.storageEvents.invocations.sync || 0), 0);
    await worker.evaluate(() => chrome.storage.sync.set({ defaultMode: "rewrite" }));
    await sleep(1000);
    const afterSync = await snapshot();
    result.syncWrite = {
      frames: afterSync.length,
      framesReached: afterSync.filter((frame, index) => (frame?.storageEvents.invocations.sync || 0) > (afterWrites[index]?.storageEvents.invocations.sync || 0)).length,
      listenerInvocations: syncInvocations(afterSync) - syncInvocations(afterWrites),
    };
    await worker.evaluate(() => chrome.storage.sync.remove("defaultMode"));

    // Scrolling: time spent in Pocketdesk handlers across all frames.
    const { page } = tabs[0];
    await page.bringToFront();
    const total = async () => (await readCounters(worker, page)).reduce((sum, frame) => add(sum, frame && { handlers: frame.handlers, timers: frame.timers }), {});
    let start = await total();
    await page.mouse.move(400, 400);
    for (let step = 0; step < 120; step += 1) {
      await page.mouse.wheel(0, step < 60 ? 120 : -120);
      await sleep(16);
    }
    await sleep(500);
    result.scroll = diffCounters(await total(), start);

    // Typing 220 characters with no snippets and check-as-you-type off.
    await page.locator("#ta").click();
    start = await total();
    await page.keyboard.type("the quick brown fox jumps over the lazy dog ".repeat(5), { delay: 5 });
    await sleep(500);
    result.typing = diffCounters(await total(), start);

    // A page left open with an underline showing.
    for (const kind of ["textarea", "editable"]) {
      await stubAnthropic(worker, "this sentence has a error");
      await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: true }));
      const live = await openTab(context, `https://live-${kind}.test/live-${kind}`);
      await sleep(1000);
      await live.page.locator("#field").click();
      await live.page.keyboard.type("this sentense has a error");
      await sleep(3500);
      const read = async () => (await readCounters(worker, live.page)).reduce((sum, frame) => add(sum, frame && { handlers: frame.handlers, timers: frame.timers }), {});
      const liveStart = await read();
      await sleep(10000);
      result[`liveIdle10s_${kind}`] = diffCounters(await read(), liveStart);
      await worker.evaluate(() => chrome.storage.sync.set({ liveCheck: false }));
      await live.page.close();
    }

    // Service worker: storage operations each time it starts.
    result.worker = await workerStarts(context, worker);
    return result;
  } finally {
    await browser.close();
  }
}

function diffCounters(after, before) {
  const out = {};
  for (const [key, value] of Object.entries(after || {})) {
    if (typeof value === "number") out[key] = +(value - (before?.[key] || 0)).toFixed(3);
    else if (value && typeof value === "object") out[key] = diffCounters(value, before?.[key]);
  }
  return out;
}

// Stops the idle worker the way Chrome does after 30 s, then wakes it with the
// port a Fix request opens. Returns the storage operations of the first start
// and of the restart, as the worker shim recorded them.
async function workerStarts(context, worker) {
  const holder = await context.newPage();
  await holder.goto(new URL("/capture.html", worker.url()).href);
  const waker = await context.newPage();
  await waker.goto(new URL("/options.html", worker.url()).href);
  const cdp = await context.newCDPSession(holder);
  let versionId = null;
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => { versionId = versions.at(-1)?.versionId ?? versionId; });
  await cdp.send("ServiceWorker.enable");
  await sleep(500);
  await cdp.send("ServiceWorker.stopWorker", { versionId });
  await sleep(1500);
  await waker.evaluate(() => {
    const port = chrome.runtime.connect({ name: "quill-api" });
    setTimeout(() => port.disconnect(), 500);
  });
  await sleep(2500);
  const starts = await waker.evaluate(async () => {
    const all = await chrome.storage.session.get(null);
    return Object.keys(all).filter((key) => key.startsWith("benchWorker:")).sort().map((key) => all[key]);
  });
  await holder.close();
  await waker.close();
  return { firstStart: starts[0] || null, wake: starts.length > 1 ? starts.at(-1) : { error: "worker did not restart" } };
}

// ---- reporting ----
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
function summarize(rows, pick) {
  const values = rows.map(pick).filter((value) => Number.isFinite(value));
  if (!values.length) return null;
  return { median: +median(values).toFixed(3), min: +Math.min(...values).toFixed(3), max: +Math.max(...values).toFixed(3), n: values.length };
}

function staticSizes(dir) {
  return fs.readFile(path.join(dir, "manifest.json"), "utf8").then(async (text) => {
    const manifest = JSON.parse(text);
    const files = manifest.content_scripts.flatMap((entry) => entry.js);
    let bytes = 0;
    for (const file of files) bytes += (await fs.stat(path.join(dir, file))).size;
    return { contentScripts: files.length, contentScriptBytes: bytes, allFrames: manifest.content_scripts.some((entry) => entry.all_frames), permissions: manifest.permissions, hostPermissions: manifest.host_permissions };
  });
}

async function main() {
  const results = { date: new Date().toISOString(), chromium: /chromium-\d+/.exec(chromium.executablePath())?.[0] || "unknown", node: process.version, platform: `${os.platform()} ${os.release()} ${os.arch()}`, cpus: os.cpus().length, memGb: Math.round(os.totalmem() / 2 ** 30), config: { SUITES, TAB_COUNTS, REPS, IDLE_MS, LIVE_IDLE_MS }, static: {}, scale: [], scenarios: [], counts: {} };
  for (const variant of EXTENSIONS) results.static[variant.name] = await staticSizes(variant.dir);
  const log = (...parts) => console.error(new Date().toISOString().slice(11, 19), ...parts);
  const save = async () => { if (OUT) await fs.writeFile(OUT, JSON.stringify(results, null, 2)); };

  for (let rep = 0; rep < REPS; rep += 1) {
    // Rotate the order each repetition.
    const order = VARIANTS.map((_, index) => VARIANTS[(index + rep) % VARIANTS.length]);
    if (SUITES.includes("scale")) {
      for (const tabs of TAB_COUNTS) {
        for (const variant of order) {
          const row = await scaleRun(variant, tabs);
          row.rep = rep;
          results.scale.push(row);
          log("scale", variant.name, tabs, JSON.stringify(row.perTab), JSON.stringify(row.idle));
          await save();
        }
      }
    }
    if (SUITES.includes("scenarios")) {
      for (const scenario of ["scroll", "typing", "live-textarea", "live-editable"]) {
        for (const variant of order) {
          if (scenario.startsWith("live-") && !variant.dir) continue;
          const row = { variant: variant.name, scenario, rep, ...await scenarioRun(variant, scenario) };
          results.scenarios.push(row);
          log("scenario", scenario, variant.name, JSON.stringify(row));
          await save();
        }
      }
    }
  }
  if (SUITES.includes("counts")) {
    for (const variant of EXTENSIONS) {
      results.counts[variant.name] = await countsRun(variant);
      log("counts", variant.name, JSON.stringify(results.counts[variant.name]));
      await save();
    }
  }

  results.summary = { scale: {}, scenarios: {} };
  for (const tabs of TAB_COUNTS) {
    for (const variant of VARIANTS) {
      const rows = results.scale.filter((row) => row.tabs === tabs && row.variant === variant.name);
      if (!rows.length) continue;
      results.summary.scale[`${tabs}:${variant.name}`] = {
        heapMbPerTab: summarize(rows, (row) => row.perTab.heapMb),
        listenersPerTab: summarize(rows, (row) => row.perTab.listeners),
        loadScriptMsPerTab: summarize(rows, (row) => row.perTab.loadScriptMs),
        loadTaskMsPerTab: summarize(rows, (row) => row.perTab.loadTaskMs),
        idleScriptMsAllTabs: summarize(rows, (row) => row.idle.scriptMsAllTabs),
        idleProcessCpuS: summarize(rows, (row) => row.idle.processCpuS),
        rendererRssMb: summarize(rows, (row) => row.processes.settled.rendererRssMb),
        totalRssMb: summarize(rows, (row) => row.processes.settled.rssMb),
        renderers: summarize(rows, (row) => row.processes.settled.renderers),
        loadMs: summarize(rows, (row) => row.loadMs),
      };
    }
  }
  for (const scenario of new Set(results.scenarios.map((row) => row.scenario))) {
    for (const variant of VARIANTS) {
      const rows = results.scenarios.filter((row) => row.scenario === scenario && row.variant === variant.name);
      if (!rows.length) continue;
      const entry = {};
      for (const key of ["scriptMs", "taskMs", "layouts", "layoutMs", "styleRecalcs", "styleMs"]) {
        const stat = summarize(rows, (row) => row[key]);
        if (stat) entry[key] = stat;
      }
      results.summary.scenarios[`${scenario}:${variant.name}`] = entry;
    }
  }
  await save();
  console.log(JSON.stringify(results.summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
