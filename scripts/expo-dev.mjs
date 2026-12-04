// Starts the Expo dev server with the local-only settings this project needs.
//
// Why a wrapper: the Expo CLI performs a remote version check during startup.
// On machines with restricted network access that check fails and takes the whole
// dev server down. Offline mode skips it and keeps Metro running. These env vars
// only affect the CLI; the app itself still talks to the local API.
import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const expoDir = path.dirname(require.resolve("expo/package.json"));
const cli = path.join(expoDir, "bin", "cli");

const args = ["start", "--localhost", "--port", process.env.EXPO_PORT ?? "8081", ...process.argv.slice(2)];

const child = spawn(process.execPath, [cli, ...args], {
  stdio: "inherit",
  env: {
    ...process.env,
    EXPO_OFFLINE: "1",
    EXPO_NO_DOCTOR: "1",
    EXPO_NO_TELEMETRY: "1",
  },
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => child.kill(sig));
}
