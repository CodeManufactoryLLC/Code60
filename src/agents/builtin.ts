import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Launch command of the built-in Code60 Agent (`src/commuter`), resolved at spawn time. */
export const BUILTIN_AGENT_COMMAND = "code60-agent";

/**
 * Rewrites the symbolic built-in agent command to the bundled entry point, run by this
 * process's own Node. Built output runs `dist/commuter/index.js`; a source checkout
 * (tests, development) runs `src/commuter/index.ts` through tsx. Other commands pass through.
 */
export function resolveBuiltinCommand(
  command: readonly [string, ...string[]],
): readonly [string, ...string[]] {
  if (command[0] !== BUILTIN_AGENT_COMMAND) return command;
  const args = command.slice(1);
  const built = fileURLToPath(new URL("../commuter/index.js", import.meta.url));
  if (existsSync(built)) return [process.execPath, built, ...args];
  const source = fileURLToPath(new URL("../commuter/index.ts", import.meta.url));
  return [process.execPath, "--import", "tsx", source, ...args];
}
