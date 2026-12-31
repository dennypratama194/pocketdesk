# Pocketdesk

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="icons/logo-dark.svg">
  <img src="icons/logo.svg" alt="Pocketdesk" width="280">
</picture>

**Grammar fixes, snippets, screenshots, fonts and colors in one popup.**

Pocketdesk puts everyday writing and design tools in your Chrome toolbar. Polish selected text, expand a snippet, capture a page, identify a font, or copy a color while you work.

Pocketdesk uses Anthropic's API with **your own API key**. There is no Pocketdesk account, hosted Pocketdesk backend, or subscription required by this project. Anthropic usage is billed to your own API account.

## What it does

- **Fix grammar:** Correct mistakes and awkward English while preserving your meaning and tone.
- **Rewrite:** Improve clarity, flow, and wording without changing your intent.
- **Check as you type (optional):** Popup → gear → **Underline mistakes as I type**. Pause for a moment and mistakes in the paragraphs you typed or pasted into a multi-line editor get a red underline; click one to accept or ignore the correction. Off by default. It uses Haiku unless you pick another model for it in settings.
- **Snippets:** Save reusable text under a shortcut such as `/intro` (popup → **Snippets**). The popup lists them; click one to copy it, or choose **Add snippet**. Typing the shortcut expands it. In plain text boxes, the first `[placeholder]` is selected.
- **Full-page screenshot:** Popup → **Capture** scrolls through first to load lazy images and reveal sections, finishes fade-ins, and joins one shot per screen into an image you can download as PNG or PDF. Tall pages are cut into pieces of 8,000 pixels (one multi-page PDF, a ZIP of all the PNGs, and a download link per piece) so each stays sharp and readable; only pages beyond about 50,000 pixels are cut off. App layouts that scroll in one large panel are captured; other scrolling boxes are not expanded.
- **Color picker:** Popup → **Color** samples any pixel on screen and copies its hex value. Click a value to copy RGB or HSL; your last 16 colors are kept.
- **Identify fonts:** Popup → **Fonts**, then hover text to see its font, size and weight. Click for the full stack, line height, spacing and color; Esc exits. The font shown is the first one in the stack your browser can draw, so individual characters may fall back to another. Text inside embedded frames is not inspected.
- **Review before applying:** See highlighted additions and deletions; accept or dismiss each suggestion.
- **Works where you type:** Supports ordinary text inputs, textareas, contenteditable editors, and certain rich-text editors.
- **Keyboard shortcuts:** Fix with `Alt+Shift+F`; rewrite with `Alt+Shift+R` (configurable in Chrome).
- **Model choice:** Choose between the supported Anthropic models in the extension popup.
- **Per-site control:** Turn Pocketdesk off on individual sites.

## Install from source

1. Download or clone this repository.
2. Open `chrome://extensions` in Google Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the repository folder.
5. Open the Pocketdesk popup and save an API key from [Anthropic Console](https://console.anthropic.com/).
6. Open a supported web editor, select text, then choose **Fix** or **Rewrite**.

After pulling updates, click **Reload** on the extension card and refresh your open tabs.

> **Bring your own API key:** Anthropic may charge for API usage. Pocketdesk includes basic per-minute and daily request limits, but these are not a spending guarantee. Monitor your usage and billing limits in your Anthropic account.

## Privacy and permissions

Pocketdesk injects a content script into websites so it can offer actions inside supported editors. This requires the `<all_urls>` content-script match in `manifest.json`. It does **not** automatically send all page content to Anthropic. The exception is the optional check-as-you-type setting described below.

The screenshot and font tools are not part of that content script. They load into a tab only when you start them from the Pocketdesk popup, using the `scripting` permission together with the access to the current tab (`activeTab`) that opening the popup grants. They never load into other tabs.

- By default, only the selected text you explicitly submit through **Fix**, **Rewrite**, or a keyboard shortcut is sent to Anthropic for processing.
- If you turn on **Underline mistakes as I type**, each paragraph you type or edit (three words or more) is sent to Anthropic when you pause. It skips all single-line inputs, fields with spellcheck turned off, and sites where Pocketdesk is off. It uses more API credit, and has its own limit of 20 requests per minute and 500 per day.
- Your Anthropic API key is saved in `chrome.storage.local`, not Chrome Sync. API calls are made by the extension's background service worker.
- Snippets are saved in Chrome Sync (about 8 KB each, 100 KB in total). Expanding one sends nothing to Anthropic.
- Font identification runs on your device and sends nothing.
- Screenshots are made on your device and are neither stored by Pocketdesk nor sent anywhere.
- Picked colors are saved in `chrome.storage.local` and sent nowhere.
- There is no Pocketdesk-operated backend or analytics service in this repository.
- You can disable Pocketdesk for a particular site using its popup.
- Do not submit passwords, private credentials, or other sensitive text to an AI provider.

See `manifest.json`, `background.js`, and `key-store.js` for the implementation. Anthropic's own privacy and data-handling terms apply to submitted text.

## Supported editors and limitations

Pocketdesk supports normal `<input>`, `<textarea>`, and `contenteditable` elements, plus some rich-text implementations. Compatibility varies between websites. Some editors ignore synthetic replacement events; Pocketdesk attempts to leave your original text unchanged if a safe replacement cannot be made.

Canvas-based editors such as Google Docs are not supported by this approach. Chrome also restricts extensions on internal pages such as `chrome://extensions`.

Password inputs are not supported. The extension is designed for Chrome / Chromium with Manifest V3, not mobile browsers.

## Development

Requires Node.js 20+.

```bash
npm ci
npm run verify
npx playwright install chromium
npm run test:e2e
```

`npm run verify` runs JavaScript syntax checks and the Node test suite. End-to-end tests load the extension in Chromium and stub API responses, so the tests do not require a live API key.

`npm run bench -- --baseline <folder>` measures memory, CPU and listener counts with no extension, with an older copy of the extension in `<folder>`, and with this one, at 1, 10, 25 and 50 open tabs. See `tests/perf/bench.js` for the options.

The extension has no runtime npm dependencies. The code is organized into small, framework-free modules for the background worker, editor adapters, diff rendering, request budgets, prompts, and settings.

## Contributing and reporting issues

Bug reports, compatibility reports, and pull requests are welcome once the repository is publicly released. Please include the affected site/editor type, Chrome version, expected behavior, and steps to reproduce. **Do not paste API keys, private text, or account details into issues.**

For security concerns, contact the maintainer privately rather than publishing exploit details or credentials in a GitHub issue.

## Project status

Pocketdesk is under active development. Compatibility with third-party web editors is best-effort, and AI suggestions should be reviewed before accepting them.

