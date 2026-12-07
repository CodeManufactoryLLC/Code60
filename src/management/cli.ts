import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { managementRequest, pairingControl, rootsControl } from "../gateway/index.js";
import { hostPlatform } from "../platform/index.js";
import { runHeartbeatCli } from "./heartbeat.js";
import { runTelemetryCli } from "./telemetry.js";
import { runUsageCli } from "./usage.js";

async function confirmChange(description: string, flags: readonly string[]) {
  if (flags.includes("--yes")) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("Explicit consent is required. Supply --yes for a local setting change.");
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(?:es)?$/i.test((await input.question(`${description} [y/N] `)).trim());
  } finally {
    input.close();
  }
}
/** Read-only: reports this runtime and the running backend. It never starts or repairs anything. */
async function backendStatus(env: NodeJS.ProcessEnv) {
  const live = await managementRequest(env, "status").catch(() => null);
  return {
    runtime: { node: process.versions.node, platform: hostPlatform().target },
    backend: { available: !!live },
    database: live?.database ?? { state: "unavailable" },
    engines: live?.engines ?? { bundled: false, state: "unavailable" },
  };
}
export async function runManagement(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  if (Number(process.versions.node.split(".")[0]) !== 24)
    throw new Error("Code60 requires Node 24.");
  const [command = "open", action, ...flags] = args;
  if (command === "status") {
    if (args.length !== 1) throw Error("Use code60 status.");
    process.stdout.write(`${JSON.stringify(await backendStatus(env))}\n`);
    return;
  }
  if (command === "usage") {
    await runUsageCli(args.slice(1), env);
    return;
  }
  if (command === "heartbeat") {
    await runHeartbeatCli(args.slice(1), env);
    return;
  }
  if (command === "telemetry") {
    await runTelemetryCli(args.slice(1), env);
    return;
  }
  if (command === "--help" || command === "help") {
    process.stdout.write(
      "code60 status\ncode60 usage [--since 24h|7d|30d|all|ISO] [--until ISO] [--provider id] [--surface name] [--format table|json|markdown|csv] [--turns] [--limit N] [--out file [--force]]\ncode60 heartbeat [status|run] [--inspect] [--json]\ncode60 telemetry [summary|errors|slow|spans|run <id>|tail|names|path|clear] [--since 10m] [--json]\ncode60 open\ncode60 pairing on|off|status [--yes]\ncode60 roots list|add <abs-path>|remove <abs-path> [--yes]\n",
    );
    return;
  }
  if (command === "roots") {
    const mode = action ?? "list";
    if (mode === "list") {
      if (flags.length > 0) throw new Error("Use code60 roots list.");
      process.stdout.write(`${JSON.stringify(await rootsControl(env, { action: "list" }))}\n`);
      return;
    }
    if (mode !== "add" && mode !== "remove")
      throw new Error("Use code60 roots list|add <abs-path>|remove <abs-path> [--yes].");
    const pathArg = flags[0];
    const restFlags = flags.slice(1);
    if (!pathArg || pathArg.startsWith("-") || restFlags.some((flag) => flag !== "--yes"))
      throw new Error("Use code60 roots list|add <abs-path>|remove <abs-path> [--yes].");
    if (
      !(await confirmChange(
        mode === "add"
          ? `Add workspace root ${pathArg}? The file selector will allow browsing this folder; active runs keep running.`
          : `Remove workspace root ${pathArg}? The file selector will no longer browse this folder; active runs keep running.`,
        restFlags,
      ))
    )
      return;
    process.stdout.write(
      `${JSON.stringify(await rootsControl(env, { action: mode, path: pathArg }))}\n`,
    );
    return;
  }
  if (command === "pairing") {
    const mode = action ?? "status";
    if (!["on", "off", "status"].includes(mode) || flags.some((flag) => flag !== "--yes"))
      throw new Error("Use code60 pairing on|off|status [--yes].");
    if (
      mode !== "status" &&
      !(await confirmChange(
        `Turn pairing ${mode}? Current browser sessions will reconnect; approved work keeps running.`,
        flags,
      ))
    )
      return;
    process.stdout.write(
      `${JSON.stringify(await pairingControl(env, mode === "status" ? undefined : mode === "on"))}\n`,
    );
    return;
  }
  if (command !== "open" || action !== undefined)
    throw new Error("Use code60 --help for supported commands.");
  // The backend is started by Code60 itself; this command never starts or waits for it.
  const pairing = await managementRequest(env, "pair").catch(() => undefined);
  if (
    !pairing ||
    typeof pairing.origin !== "string" ||
    typeof pairing.requirePairing !== "boolean" ||
    (pairing.requirePairing && typeof pairing.code !== "string")
  )
    throw new Error("The Code60 backend is not running. Start Code60, then run code60 open.");
  // Pairing is an intentional terminal result, never a diagnostic or subprocess argument.
  process.stdout.write(`Open ${pairing.origin}\n`);
  if (pairing.requirePairing)
    process.stdout.write(`Pairing code (valid for 60 seconds): ${pairing.code}\n`);
  const opener = hostPlatform().openCommand(pairing.origin);
  await new Promise<void>((resolve) =>
    execFile(opener.file, opener.args, { timeout: 5000, env }, (error) => {
      if (error) process.stderr.write("Open the address above in your browser.\n");
      resolve();
    }),
  );
}
