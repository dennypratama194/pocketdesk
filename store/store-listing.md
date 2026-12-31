# Pocketdesk: Chrome Web Store listing

## Name
Pocketdesk

## Summary (max 132 characters)
Grammar fixes, snippets, full-page screenshots, font finder and color picker in one toolbar popup. Bring your own API key.

## Category
Productivity

## Language
English

## Detailed description
Pocketdesk puts five everyday writing and design tools in one Chrome toolbar popup.

FIX AND REWRITE
Select text in any ordinary text box, then press Alt+Shift+F to fix grammar or Alt+Shift+R to rewrite it. Every change is highlighted, so you accept or ignore each one. Optionally, underline mistakes as you type (off by default).

SNIPPETS
Save reusable text under a shortcut such as /intro. Type the shortcut and it expands in place.

FULL-PAGE SCREENSHOT
Capture a whole page and download it as PNG or PDF.

FONT FINDER
Hover any text to see its font, size, weight, line height, spacing and color.

COLOR PICKER
Pick any pixel on screen, copy its hex, RGB or HSL value, and keep your last 16 colors.

BRING YOUR OWN API KEY
Grammar and rewrite use Anthropic's API with your own key. There is no Pocketdesk account, backend, subscription or analytics. Anthropic usage is billed to your own API account.

PRIVACY
- Only the text you select and submit is sent to Anthropic (plus paragraphs you type, if you turn on "Underline mistakes as I type").
- Your API key is stored on your device (chrome.storage.local), not synced.
- Snippets sync through Chrome Sync. Expanding a snippet sends nothing anywhere.
- Screenshots, font inspection and the color picker run on your device and send nothing.
- You can turn Pocketdesk off per site.

Free and open source: https://github.com/dennypratama194/pocketdesk
Privacy policy: https://pocket-desk.dev/privacy/

## Single purpose (Privacy practices tab)
Pocketdesk is a toolbar utility that helps people write and design: it fixes or rewrites the text they select, expands saved snippets, captures page screenshots, identifies fonts and picks colors.

## Permission justifications
- storage: Saves the user's API key (local), settings, snippets (sync) and recently picked colors.
- activeTab: Lets the popup's Capture, Fonts and Color tools run on the tab the user is looking at, only when they start the tool.
- scripting: Injects the screenshot and font-inspection scripts into the current tab only after the user starts them from the popup.
- Host permission https://api.anthropic.com/*: Sends the text the user chooses to fix or rewrite to Anthropic's API, using the user's own key.
- Content script on all URLs (<all_urls>, all frames): Needed to show the Fix and Rewrite suggestion UI and expand snippets inside text fields on whatever site the user is typing on. It does not send page content anywhere. Only text the user explicitly submits is sent, plus typed paragraphs if the user turns on the optional live check.

## Remote code
No. All code is packaged in the extension. The only network request is to https://api.anthropic.com.

## Data usage disclosures (Privacy practices tab)
- Collects: "Website content" (the text the user selects or types and submits) and "Authentication information" (the user's own API key, stored locally).
- Not sold, not used for unrelated purposes, not used for creditworthiness or lending.
- Privacy policy URL: https://pocket-desk.dev/privacy/

## Support
- Support/homepage URL: https://pocket-desk.dev/
- Issues: https://github.com/dennypratama194/pocketdesk/issues

## Graphics still needed
- Screenshots: 1280x800 (up to 5), e.g. fix/rewrite diff, snippets, capture, fonts, color
- Small promo tile: 440x280
- (Optional) marquee 1400x560
