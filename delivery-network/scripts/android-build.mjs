import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const windows = process.platform === "win32";
const androidDir = resolve(process.cwd(), "android");
const wrapper = windows ? ".\\gradlew.bat" : "./gradlew";
const result = spawnSync(wrapper, ["assembleDebug"], {
  cwd: androidDir,
  stdio: "inherit",
  shell: windows,
});

if (result.error) {
  console.error(`Could not start the Android build: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
