# Pocketdesk performance audit (December 2026)

Every number below comes from `tests/perf/bench.js`. The raw data is in `tests/perf/results.json`.

## Summary

- **With default settings, Pocketdesk was already idle.** In every run, at 1, 10, 25 and 50 tabs, it ran 0.00 ms of script over a 15 s idle window, both before and after these changes. The real costs were elsewhere:
  - memory in every frame of every page;
  - work while a page loads;
  - one setting, check-as-you-type, that kept forcing layouts on pages nobody was touching.
- **Biggest win: check-as-you-type with an underline showing.** On a 30 s idle page, forced layouts dropped from 180 to 0 and style recalcs from 120 to 0. Script time fell by about 60%. The 500 ms timer still fires as often as before; what dropped is the work done each time it fires.
- **The screenshot and font tools now load only when the user starts them.** They are injected from the popup instead of into every frame of every page. Each frame now loads 15.6% fewer bytes of content script, one storage read instead of three, and 10 page listeners instead of 12.
- **Smaller wins, all measured:**
  - JS heap per tab: −74 KiB (−7.8% of the extension's share).
  - Script time while a page loads: −0.5 to −1.5 ms per tab.
  - Scroll handlers: none run while scrolling.
  - Timers while typing: none.
  - Storage operations each time the service worker wakes: 1 instead of 3.
- **The largest remaining cost is outside Pocketdesk's code.** About 174 KiB per frame (80% of what is left) is the isolated world Chrome creates for any content script in a frame. The only way to cut it is to inject into fewer frames, which is a product decision (see "Remaining bottlenecks").

## Method

| | |
|---|---|
| Machine | Apple M2, 8 cores, 8 GB, macOS (Darwin 27.2), Node 24.14 |
| Browser | Playwright Chromium build 1194, headless, 1280×800 viewport |
| Variants | **none** (no extension), **baseline** (a copy of the working tree before this work), **current** |
| Repetition | 3 repetitions. Runs are interleaved and the order rotates each repetition. Tables show the median, with min–max in brackets. |
| Test page | One article page per site, each on its own host (`site-N.test`), so every tab gets its own renderer. Each page has a textarea, a contenteditable and **3 same-site iframes**, so 4 frames per tab. |

Metrics:

- **Memory:** CDP `Performance.getMetrics`, read per tab after two forced garbage collections. Heap after GC was identical in all 3 repetitions, so it is reported without a range. Memory is in KiB and MiB (1024-based) throughout.
- **Main-thread time and layout/style counts:** CDP `Performance.getMetrics`.
- **CPU time and RSS:** `ps`, summed over all Chromium processes.
- **Counts** (listeners, timers, storage calls, storage events, service-worker storage operations) come from separate runs with an instrumentation shim loaded first in the content scripts' isolated world (`tests/perf/shim-content.js`) and in the worker (`shim-worker.js`). The shim sees only Pocketdesk's own calls. Timing figures do not come from these runs.

Caveats:

- Headless Chromium does not throttle background tabs or detect occluded windows the way a visible browser does. Idle-timer costs here are therefore an upper bound for background tabs.
- RSS on macOS includes shared pages and was noisy. I make no claims from it.
- The e2e tests and the benchmark grant `<all_urls>` and `scripting` in their temporary copies of the extension, because Playwright can't click the toolbar button. So the real `activeTab` grant that on-demand injection relies on was **not** exercised automatically (see "Recommendations", item 1).

## Issues discovered, by audit area

1. **Manifest V3 and service worker lifecycle.**
   - Every time the worker started (after each 30 s idle period, for example on the first Fix or live check), it re-ran the legacy key migration: a `storage.local` read plus a `storage.sync.remove` once a key was saved. That is a write to sync, which has a write quota, on every wake.
   - Everything else is event-driven. There are no alarms, no keep-alives and no polling.
   - Capture listeners (`tabs.onActivated`/`onUpdated`) are added only for the length of a capture and then removed.
2. **Content script injection.**
   - Ten scripts (76,134 bytes) were injected into **every frame** of every page. `all_frames`, `match_about_blank` and `match_origin_as_fallback` were all set.
   - That included `capture-page.js` and `font-inspect.js`. They only work in the top frame and only after the user starts them.
   - `font-inspect.js` also created a canvas 2D context on every top-level page as soon as it loaded.
3. **Background processes, timers and polling.** With default settings, nothing. With check-as-you-type on, a 500 ms `setInterval` redrew underlines whether or not anything had changed (see area 4).
4. **Memory leaks and event listeners.**
   - No growing structures. The live-check cache is capped at 200 entries, editors are held weakly, and capture results expire after 60 s.
   - The font inspector removes all of its listeners on exit (covered by e2e).
   - However, live-check registered `scroll` (capture phase) and `resize` listeners on every frame for the life of the page. These ran on every scroll even with check-as-you-type off, which is the default.
5. **MutationObserver and DOM scanning.**
   - No MutationObserver is used.
   - While an underline was showing, live-check rebuilt the whole picture twice a second: a full walk of the editor's DOM (with `getComputedStyle` on every text node) plus a hidden mirror element for textareas. That forced 6 layouts and 2–4 style recalcs per second on a page nobody was touching.
   - With check-as-you-type on, the same walk also ran on every keystroke, even when there was nothing to draw.
   - The screenshot tool's `querySelectorAll("*")` scans run only during a capture.
6. **Grammar-check frequency, debouncing and API requests.** Already sound, so unchanged:
   - Fix and Rewrite run only on explicit action.
   - Check-as-you-type waits for a 1.5 s pause, skips paragraphs it has already checked (200-entry cache), sends at most 8 paragraphs per batch, pauses for 60 s after an error, and has its own budget (20 per minute, 500 per day).
7. **Lazy loading and code splitting.**
   - The screenshot and font tools were not lazy (fixed).
   - The color picker was already popup-only.
   - Grammar UI code (`diff.js`, `suggestion-ui.js`) loads in every frame, but it accounts for only 12 KiB of heap per tab (measured), so splitting it out is not worth it (see "Remaining bottlenecks").
8. **Bundle size and dependencies.** There are no runtime dependencies. Playwright is a dev dependency only. The content-script bundle per frame went from 76,134 to 64,238 bytes.
9. **Storage operations and caching.**
   - Every frame made **3** `chrome.storage.sync` reads on load (one of them `get(null)`) and registered 3 change listeners.
   - **Checked and ruled out:** `storage.local` writes (the request budget, written on every API call) do **not** reach content scripts. That area is set to `TRUSTED_CONTEXTS`, and 0 deliveries were measured across 20 frames, before and after.
10. **Scaling across 1, 10, 25 and 50 tabs.**
    - Per-tab heap, listeners and load-time script cost are the same at every tab count, so the total grows linearly with tabs × frames.
    - Idle script time was 0 at every tab count, both before and after.

## Optimizations implemented

| Change | Files |
|---|---|
| Screenshot and font tools are no longer content scripts. The worker injects them into the active tab's top frame with `chrome.scripting.executeScript` when the user starts them from the popup, using the `activeTab` grant the popup already provides. A guard stops a second injection from listening twice. If injection fails (Chrome pages, Web Store, files), the existing "can't run on this page" explanation is shown. Adds the `scripting` permission. Host permissions are unchanged. | `manifest.json`, `capture-worker.js`, `capture-page.js`, `font-inspect.js`, `popup.js` |
| One shared settings loader per frame (`page-settings.js`): a single `storage.sync.get(null)` and a single `storage.sync.onChanged` listener, used by Fix/Rewrite, snippets and live-check. | `page-settings.js`, `content.js`, `snippet-input.js`, `live-check.js` |
| Live-check scroll and resize listeners exist only while underlines are drawn. Redraws on scroll are batched to one per animation frame. | `live-check.js` |
| The live-check 500 ms tick now compares a cheap snapshot of the field (text, box, clip box, scroll position, viewport) and redraws only if something changed. While the tab is hidden, the tick returns at once. Chrome still fires the throttled timer, and headless Chromium never reports a tab as hidden, so this part was not measured. | `live-check.js` |
| Live-check skips reading the editor on keystrokes when there are no corrections to show, and reads `white-space` once per parent element instead of once per text node. | `live-check.js` |
| Snippet expansion returns immediately when no snippets are saved (no timer per keystroke). | `snippet-input.js` |
| The legacy API-key migration runs on install, update and browser start, and still whenever no key is found locally. It no longer runs on every worker wake. `storage.local` is still locked to trusted contexts on every start. | `background.js` |

What users will notice:

- Screenshots and font identification now also work on tabs that were open before Pocketdesk was installed or updated, without a refresh.
- The fallback "Refresh this page" text now reads "Pocketdesk couldn't reach this page. Refresh it and try again." The old text blamed installation, which no longer applies.

Nothing else in the UI or settings changed.

### Shared infrastructure

What is now shared:

- **Settings in content scripts.** One loader (`page-settings.js`) reads `chrome.storage.sync` once per frame and owns the only change listener. Fix/Rewrite, snippets and check-as-you-type all subscribe to it, where each used to make its own reads and keep its own listener.
- **Page tools.** The screenshot and font tools go through one injection helper in the worker (`injectPageScript` in `capture-worker.js`), with one mapping from "Chrome refused" to the popup's existing "can't run on this page" notice. Before, the font tool messaged the page directly from the popup and had its own error path.

What stays separate on purpose:

- `capture-page.js` and `font-inspect.js` remain self-contained. They are injected on their own, into a page that may predate the current extension, so they can't rely on the static content scripts being present or current.
- For the same reason, the font inspector builds its own closed shadow root instead of calling `QuillSuggestionUI.createShadowHost`.
- The UMD modules (`config.js`, `snippets.js`, `key-store.js`, `budget.js`) were already shared between the worker, the popup and the content scripts, and are unchanged.

## Before and after

### Per tab (4 frames), measured at 1, 10, 25 and 50 tabs

Values were identical at every tab count unless a range is shown. "Overhead" means the variant minus no extension (none: 1.639 MiB heap, 0 listeners).

| Metric | Baseline | Current | Change |
|---|---|---|---|
| JS heap overhead per tab, after GC | 0.923 MiB | 0.851 MiB | **−74 KiB (−7.8%)** |
| …at 50 tabs | 46.2 MiB | 42.6 MiB | −3.6 MiB |
| Event listeners per tab (CDP `JSEventListeners`) | 48 | 40 | −8 |
| Content scripts per frame | 10 files, 76,134 B | 9 files, 64,238 B | −15.6% |
| `storage.sync` reads per frame on load | 3 | 1 | −67% (600 → 200 at 50 tabs) |
| Storage change listeners per frame | 3 | 1 | −67% |
| Listener calls for one settings change (20 frames) | 60 | 20 | −67%. All 20 frames are still reached. |
| Idle script time, all tabs, 15 s | 0.00 ms | 0.00 ms | none (already idle) |

Script time while loading, per tab (CDP `ScriptDuration`):

| Tabs | Baseline | Current |
|---|---|---|
| 1 | 10.99 ms (6.58–12.77) | 3.57 ms (2.71–7.84) |
| 10 | 4.18 ms (3.57–4.73) | 2.72 ms (2.72–2.78) |
| 25 | 3.18 ms (3.17–3.45) | 2.64 ms (2.56–2.69) |
| 50 | 3.18 ms (3.04–3.23) | 2.61 ms (2.58–2.71) |

At 10, 25 and 50 tabs the ranges do not overlap. At 1 tab they do, because of cold compiles, so treat that row as indicative only.

**Not claimed, because the ranges overlap and the direction is inconsistent.** Some of these moved the wrong way; I read them as noise, not as regressions or wins:

| Metric | No extension | Baseline | Current |
|---|---|---|---|
| Load task time per tab, 1 tab | 60.1 ms (31.9–97.5) | 115.5 ms (65.0–122.7) | 47.0 ms (44.7–106.5). Below "no extension", so noise. |
| Load task time per tab, 10 tabs | 170.3 ms (160.7–179.2) | 243.0 ms (216.9–252.2) | 243.4 ms (209.6–263.9) |
| Load task time per tab, 25 tabs | 446.7 ms (443.4–463.7) | 664.5 ms (651.5–674.4) | 718.1 ms (643.1–746.0). Worse median. |
| Load task time per tab, 50 tabs | 1125.4 ms (1011.8–1794.5) | 1576.5 ms (1370.4–2360.2) | 1347.6 ms (1318.0–1440.5) |
| Typing, main-thread task time | 232.7 ms (147.7–257.3) | 100.9 ms (99.1–270.8) | 148.9 ms (131.6–312.0). Worse median. |
| Idle process CPU, 15 s, 25 tabs | 0.50 s (0.41–0.52) | 0.53 s (0.44–0.57) | 0.59 s (0.50–0.64). Worse median. |
| Idle process CPU, 15 s, 50 tabs | 0.88 s (0.59–1.08) | 0.85 s (0.79–1.31) | 0.84 s (0.83–0.91) |
| Chromium RSS overhead, 1/10/25/50 tabs | – | 106 / 151 / 254 / 362 MiB | 103 / 135 / 203 / 355 MiB. Ranges overlap. |
| Time to open all tabs | – | – | Noisy in every variant. |

Task time includes rendering of the test pages, which dominates it and varies from run to run. Script time, which only counts JavaScript, is consistent across repetitions.

### Scenarios (one tab, 3 repetitions)

| Scenario | Metric | Baseline | Current |
|---|---|---|---|
| Scroll a 4-frame page (120 wheel steps) | Pocketdesk scroll-handler calls (shim) | 79 | **0** |
| | Script time (CDP) | 1.69 ms (0.83–1.96) | 0.00 ms (0.00–0.00) |
| Type 220 characters, defaults | Timers scheduled (shim) | 220 | **0** |
| | Time in Pocketdesk handlers and timers (shim, 1 run) | 12.3 ms | 7.7 ms |
| | Script time (CDP) | 4.93 ms (4.12–13.35) | 5.78 ms (4.88–10.83). No measurable difference. |
| Check-as-you-type, textarea with an underline, 30 s idle | Forced layouts | 180 (180–183) | **0** |
| | Style recalcs | 120 (120–122) | **0** |
| | Layout + style time | 18.4 ms | 0 ms |
| | Script time | 29.2 ms (23.4–49.7) | 11.4 ms (7.2–15.0) |
| | Main-thread task time | 157.6 ms (146.8–203.4) | 69.6 ms (60.8–85.4) |
| Check-as-you-type, contenteditable with an underline, 30 s idle | Forced layouts | 120 | **0** |
| | Style recalcs | 60 | **0** |
| | Layout + style time | 19.6 ms | 0 ms |
| | Script time | 30.5 ms (16.4–33.9) | 10.4 ms (5.8–18.6) |
| | Main-thread task time | 169.1 ms (119.5–193.2) | 52.0 ms (25.0–140.9) |

### Service worker storage operations (shim)

| When | Baseline | Current |
|---|---|---|
| Each wake after idle | `setAccessLevel`, `local.get`, `sync.remove` | `setAccessLevel` |
| First start after install | 2 `setAccessLevel`, 2 `local.get`, 2 `sync.get` | 2 `setAccessLevel`, 1 `local.get`, 1 `sync.get` |

## Remaining bottlenecks

Where the remaining 872 KiB per tab goes. Each row is a trimmed copy of the current extension, measured on the same 4-frame page:

| Content scripts injected | Heap overhead per tab |
|---|---|
| One empty file, all frames | 695.5 KiB |
| `config.js` + `page-settings.js`, all frames | 723.0 KiB |
| Everything, all frames (current) | 871.5 KiB |
| Everything minus `diff.js` and `suggestion-ui.js` | 859.1 KiB |
| Everything, top frame only | 244.8 KiB |

1. **Per-frame isolated world: about 174 KiB per frame, 80% of the remaining memory.** Chrome creates it for any content script, however small. `all_frames` + `match_about_blank` + `match_origin_as_fallback` put one in every frame, including ad and analytics iframes. A page with 15 ad frames would cost roughly 2.5 MiB. That is an estimate from same-site frames: cross-site ad frames run in other renderer processes, so their cost lands there instead. Top frame only would cut the test page from 872 KiB to 245 KiB, but it breaks Fix, snippets and live-check inside iframe editors (covered by the "works inside iframes" e2e test).
2. **Pocketdesk's own code: about 44 KiB per frame.** Lazy-loading the grammar UI would save only about 12 KiB per tab. It would also need `web_accessible_resources` (which lets any site detect the extension) or a build step. Not recommended.
3. **The live-check tick still runs every 500 ms while underlines are showing**, at about 0.35 ms of script per second (11.4 ms and 10.4 ms per 30 s, measured). It is still needed: a page script that clears a textarea fires no event, and observers can't see textarea values. It stops when the underlines go away. While a tab is hidden, the timer still fires (throttled by Chrome) but returns at once.
4. **The service worker runs in its own process** (+1 renderer, about 100 MiB RSS on macOS including shared pages) while it is awake. Chrome stops it after 30 s of inactivity. Nothing in Pocketdesk keeps it alive.
5. **The selection check on every `keyup`** costs about 25 µs per keystroke. Negligible.

## Estimated impact on Chrome performance

- **Memory:** 74 KiB less JS heap per 4-frame tab, about 18 KiB per frame. At 50 such tabs that is 3.6 MiB. It scales with frame count, so pages with many iframes save more.
- **Page load:** about 0.5–1.5 ms less main-thread script per tab at `document_idle`. That is 17–35% of Pocketdesk's own load-time script cost, and small compared with the page's own work.
- **Idle CPU and battery, default settings:** unchanged at zero. That target was already met.
- **Idle CPU and battery with check-as-you-type on:** the meaningful win. A page left open with underlines no longer forces 4–6 layouts and 2–4 style recalcs per second.
  - The number of wakeups did not change: the timer fires 20 times per 10 s in both builds (shim).
  - The work per wakeup dropped from 26.8 ms to 3.2 ms (textarea) and from 14.8 ms to 4.2 ms (contenteditable) of Pocketdesk script per 10 s.
  - Fewer wakeups would need Recommendation 5.
- **Storage and IPC:** two thirds fewer storage reads on every page and frame load, fewer listener calls when settings change, and no sync write on every worker wake.

## Recommendations

1. **Before release:**
   - Load the real (unmodified) build from the toolbar.
   - Confirm that Screenshot and Fonts work on an ordinary site, and that the Chrome Web Store and `chrome://` pages show the "can't run" notice.
   - Open a PDF in Chrome's viewer and try both tools. The expected result is the existing PDF notice. Before, the static script never answered on PDF tabs. Now `executeScript` into the viewer's top frame might succeed, and capture would then run on the viewer's wrapper page instead. Headless Chromium can't show the viewer, so this was not tested.
   - Confirm that the update dialog shows no new permission warning for `scripting`. Chrome documents none for it.
   - E2E cannot cover the `activeTab` path.
2. **Reduce frames (bottleneck 1):**
   - Use `exclude_matches` for well-known ad and analytics frame hosts. Each excluded same-site frame saves about 174 KiB. It needs a maintained list, and it won't catch `about:blank` ad frames.
   - Check whether `match_origin_as_fallback` (`blob:`, `data:` and `filesystem:` frames) is still needed by any supported editor.
3. **Guard against regressions:** heap-after-GC was identical in every repetition. A CI check that fails if per-tab overhead on the bench page exceeds about 0.9 MiB, or listeners per frame exceed 10, would catch them cheaply.
4. **Popup:** it makes 5 storage reads when it opens. They could be 2 (one sync, one local). This only affects popup open time and was not measured.
5. **Fewer background wakeups for check-as-you-type:** clear the 500 ms interval on `visibilitychange` when the tab becomes hidden, and restart it with an immediate refresh when it is visible again. Not done here: headless Chromium never reports a tab as hidden, so the change could be neither tested nor measured. Measure it in a visible browser with Chrome's Task Manager.

## Tests

- `npm run verify`: 37/37 pass. The security test now also asserts the permission list and the new content-script list. Host permissions are unchanged.
- `npm run test:e2e`: 26/26 (20 before this work). Six tests are new. The first five also passed against the baseline before any code changed, so they guard behaviour rather than describe the new design:
  - removing underlines when the page empties a textarea itself;
  - the same for a contenteditable;
  - underlines following a layout shift;
  - starting the font inspector twice gives one inspector, and links work after Esc;
  - capturing the same page twice.

  The sixth tests the "can't run on this page" notice for both tools on a `chrome://` page. In addition, the existing page-preparation test now checks that the capture script is absent until the worker injects it.
- Two stability notes:
  - The new capture-twice test was briefly flaky: a new tab can report `about:blank` before its URL commits. It now waits for the URL.
  - In one of six full e2e runs after the change, Chromium hung in the first test and every later test failed instantly. It did not reproduce in the next three full runs (26/26 each).

## Reproduce

```bash
# Snapshot an older build to compare against, then:
npm run bench -- --baseline /path/to/old-copy --tabs 1,10,25,50 --reps 3 --out tests/perf/results.json
```
