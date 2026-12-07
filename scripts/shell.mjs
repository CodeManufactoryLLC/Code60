// Runs the desktop shell from a source checkout: builds nothing, expects `npm run build` first.
// The backend runs on the same Node.js that runs this script, never on Electron's.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const electron = createRequire(import.meta.url)("electron");
const child = spawn(electron, [root, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CODE60_SHELL_NODE: process.execPath },
});
child.on("exit", (code, signal) => {
  process.exitCode = signal ? 1 : (code ?? 0);
});
