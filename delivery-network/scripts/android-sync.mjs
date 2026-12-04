import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const at = clean.indexOf("=");
    if (at < 0) continue;
    const key = clean.slice(0, at).trim();
    let value = clean.slice(at + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

const local = readEnv(resolve(process.cwd(), ".env.local"));
const serverUrl = process.env.CAPACITOR_SERVER_URL || local.CAPACITOR_SERVER_URL;
if (serverUrl) console.log(`Syncing Android with server URL ${serverUrl}`);
else console.warn("CAPACITOR_SERVER_URL is not set: the Android app will show the offline shell. Set it in .env.local before syncing.");

const cli = resolve(process.cwd(), "node_modules/@capacitor/cli/bin/capacitor");
const result = spawnSync(process.execPath, [cli, "sync", "android"], {
  stdio: "inherit",
  env: { ...process.env, ...(serverUrl ? { CAPACITOR_SERVER_URL: serverUrl } : {}) },
});
process.exit(result.status ?? 1);
