// npm run release              verify, build the store zip, upload it as a draft
// npm run release -- --publish submit the uploaded draft for review
// npm run release -- --status  show the store's status for the item
// Credentials come from .env and are never printed.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import chromeWebstoreUpload from "chrome-webstore-upload";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const REQUIRED = ["EXTENSION_ID", "PUBLISHER_ID", "CLIENT_ID", "CLIENT_SECRET", "REFRESH_TOKEN"];

function loadEnv() {
  const file = path.join(root, ".env");
  const values = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (match) values[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const missing = REQUIRED.filter((name) => !values[name]);
  if (missing.length) {
    console.error(`Missing in .env: ${missing.join(", ")}. See .env.example.`);
    process.exit(1);
  }
  return values;
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit", shell: false });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

async function showStatus(env) {
  const store = chromeWebstoreUpload({
    extensionId: env.EXTENSION_ID,
    publisherId: env.PUBLISHER_ID,
    clientId: env.CLIENT_ID,
    clientSecret: env.CLIENT_SECRET,
    refreshToken: env.REFRESH_TOKEN,
  });
  const status = await store.get();
  const revision = (item) => (item ? `${item.state ?? "?"}${item.distributionChannels ? ` ${JSON.stringify(item.distributionChannels)}` : ""}` : "none");
  console.log(`Published: ${revision(status.publishedItemRevisionStatus)}`);
  console.log(`Submitted: ${revision(status.submittedItemRevisionStatus)}`);
  if (status.lastAsyncUploadState) console.log(`Last upload: ${status.lastAsyncUploadState}`);
  if (status.takenDown || status.warned) console.log(`Policy flags: takenDown=${Boolean(status.takenDown)} warned=${Boolean(status.warned)}`);
}

const mode = process.argv.includes("--publish") ? "publish" : process.argv.includes("--status") ? "status" : "upload";
const env = loadEnv();
const cli = path.join(path.dirname(require.resolve("chrome-webstore-upload-cli/package.json")), "source", "cli.js");
const childEnv = { ...process.env, ...Object.fromEntries(REQUIRED.map((name) => [name, env[name]])) };

if (mode === "upload") {
  if (!process.env.npm_execpath) {
    console.error("Run this through npm: npm run release");
    process.exit(1);
  }
  run(process.execPath, [process.env.npm_execpath, "run", "verify"]);
  run(process.execPath, [path.join(root, "scripts", "build-zip.js")]);
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  // "upload" only: without a command the CLI would also publish.
  run(process.execPath, [cli, "upload", "--source", path.join(root, "store", `pocketdesk-${version}.zip`)], childEnv);
  console.log("Uploaded as a draft. Run `npm run release -- --publish` to submit it for review.");
}
if (mode === "publish") run(process.execPath, [cli, "publish"], childEnv);
await showStatus(env);
