// Builds store/pocketdesk-<version>.zip from the runtime files only.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { zip } = require("../zip.js");

const root = path.join(__dirname, "..");
const FILES = [
  "manifest.json",
  "background.js", "brand.css", "budget.js", "capture-page.js", "capture-worker.js", "capture.html", "capture.js",
  "color-picker.js", "color.js", "config.js", "content.js", "diff.js", "editor-adapters.js", "font-inspect.js",
  "key-store.js", "live-check.js", "options.html", "options.js", "page-settings.js", "pdf.js", "popup.html",
  "popup.js", "prompts.js", "snippet-input.js", "snippets.js", "suggestion-ui.js", "zip.js",
  "icons/pocketdesk-16.png", "icons/pocketdesk-32.png", "icons/pocketdesk-48.png", "icons/pocketdesk-128.png",
  "icons/logo-dark.svg",
];

// Every local file the manifest, pages and scripts load must be in the package.
function referencedFiles() {
  const found = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  JSON.stringify(manifest).replace(/"([\w./-]+\.(?:js|css|html|png|svg))"/g, (_, file) => found.add(file));
  for (const file of FILES.filter((name) => /\.(html|js)$/.test(name))) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const patterns = [/(?:src|href)="([\w./-]+)"/g, /importScripts\(([^)]*)\)/g, /files: \[([^\]]*)\]/g, /injectPageScript\([^,]+,\s*"([\w./-]+)"/g, /getURL\("([\w./-]+\.\w+)/g];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        for (const name of match[1].match(/[\w./-]+\.(?:js|css|html|png|svg)/g) || []) found.add(name);
      }
    }
  }
  return [...found].filter((name) => !/^https?:/.test(name));
}

async function build() {
  const missing = referencedFiles().filter((name) => !FILES.includes(name));
  if (missing.length) throw new Error(`Referenced but not packaged: ${missing.join(", ")}`);
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const out = path.join(root, "store", `pocketdesk-${version}.zip`);

  const files = FILES.map((name) => ({ name, blob: new Blob([fs.readFileSync(path.join(root, name))]) }));
  const archive = await zip(files, { deflate: (data) => zlib.deflateRawSync(data, { level: 9 }) });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(await archive.arrayBuffer()));
  return out;
}

if (require.main === module) {
  build().then((out) => console.log(`Built ${path.relative(root, out)} (${FILES.length} files, ${fs.statSync(out).size} bytes)`), (error) => {
    console.error(error.message);
    process.exit(1);
  });
} else {
  module.exports = { build, FILES };
}
