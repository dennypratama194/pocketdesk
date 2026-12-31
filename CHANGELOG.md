# Changelog

## 2.2.3

### Fixes

- Fix and Rewrite change only the words that differ. Links, bold, images and paragraphs in the selection stay as they are, and no blank lines are added between paragraphs. In formatted text, Ctrl+Z takes back one piece at a time.
- Fixes, snippets and underlines now work in editors that keep their own copy of the text: Lexical, Slate, CKEditor 5 and Draft.js. A snippet could leave its shortcut behind, an accepted underline could garble the word, and in Slate the screen showed the correction while the editor kept the old text.
- Fixing a triple-clicked line no longer joins it to the next one.
- A reply that Claude declines, or that breaks off, is reported as an error. Before, half a reply looked like a finished correction, and accepting it deleted the rest of the text.
- Check as you type works through a long paste by itself, 20 paragraphs a minute, instead of stopping with an error.
- Text that is already correct says "No changes needed".
- Clearer message when there is no connection, and a button to the settings when no API key is saved.
- Added and removed words are easier to read.

## 2.2.2

### Full-page screenshot

- Very tall pages are split into 8,000-pixel pieces: a multi-page PDF, one ZIP of all the PNGs, and a download link above each piece, instead of one huge image that viewers shrink to a sliver. The height limit rose from 32,000 to 50,000 pixels.

### Fixes

- After Pocketdesk is updated or reloaded, open tabs say so and offer a **Refresh page** button instead of a generic error. Check as you type stops retrying quietly on those tabs.

## 2.2.0

Quill, a grammar extension, becomes **Pocketdesk**: writing and web tools in one popup.

### Renamed and redesigned

- Black and white, frosted-glass look for the popup, pages, on-page panels and toolbar icon. The popup's own window frame is drawn by Chrome and can't be restyled.
- New name, icons, logo and palette (`brand.css`). Saved keys, settings, snippets and keyboard shortcuts keep working. Internal identifiers still use `quill`.
- The popup is a row of tool tiles with Grammar first and open by default. Settings moved behind a gear icon.
- Without a saved API key, the Grammar panel points to the gear instead of opening Settings.

### Text snippets

- Type a shortcut such as `/intro` to expand saved text. In plain text boxes the first `[placeholder]` is selected.
- Shortcuts that would shadow each other are rejected.
- The popup lists saved snippets (click to copy). Creating, editing and deleting happen on a full page, because the popup closes on any outside click.
- Forms, dates and rich formatting are out of scope.

### Check as you type

- Optional red underlines in multi-line editors, with Accept or Ignore per correction. Off by default.
- Uses Claude Haiku by default, with its own request budget (20 per minute, 500 per day). A local, free checker (Harper) was considered and not chosen.
- Checks typed, pasted and script-written paragraphs, including editors that write their own DOM.
- The `thinking` setting sent to the API now depends on the model, so Haiku requests are valid.

### Full-page screenshot

- Scrolls the page first to load lazy images and reveal sections, then stitches the shots. Download as PNG or PDF (a built-in one-image PDF writer, no library).
- Captures app layouts that scroll inside one large panel.
- Restores scroll position and styles afterwards, and stops if you switch tabs.

### Color picker

- Uses the browser's EyeDropper. Copies HEX, RGB or HSL and keeps the last 16 colors on this device.

### Font inspector

- Hover text to see its font, size and weight. Click for details, Esc to exit.

### Pages Chrome blocks

- The popup explains why a tool can't run (Chrome pages, Web Store, PDF viewer, local files) instead of only asking for a refresh.

### Performance

Measured before and after, details in [tests/perf/REPORT.md](tests/perf/REPORT.md).

- The screenshot and font tools are injected only when started. This adds the `scripting` permission. Host permissions are unchanged.
- One settings loader per frame replaces three storage reads and three listeners.
- Check as you type, 30 s idle with an underline: forced layouts 180 to 0, style recalcs 120 to 0. The 500 ms timer still fires; it does less each time.
- Added heap per 4-frame tab: 0.923 to 0.851 MiB.
- No timer per keystroke without snippets. The legacy key migration no longer runs on every service worker wake.
- Added `npm run bench`.

### Known limits

- Fonts and screenshots through the real toolbar button (the `activeTab` grant) are not covered by automated tests.
- Behavior on PDF tabs after on-demand injection is untested.
- Check as you type has not been confirmed working in WhatsApp Web, Gmail, Slack or Notion.
- Underlines show the correction without explaining it.
- Canvas editors such as Google Docs are not supported.
- Very tall pages are cut off, and only one scrolling panel per page is captured.
- The name "Pocketdesk" has not been checked against the Chrome Web Store or trademarks.
