import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { type SetupProvider, STANDARD_AGENT_COMMANDS } from "../bridge/index.js";
import {
  assertSupportedPlatform,
  environmentValue,
  hostPlatform,
  searchWindowsPath,
} from "../platform/index.js";

type Command = readonly [string, ...string[]];
export class ProviderMissingError extends Error {
  /** @param what The provider, or the part of it, that is missing. */
  constructor(what: string) {
    super(`${what} was not found.`);
  }
}
interface Provider extends SetupProvider {
  command: Command;
  prerequisites?: string[];
}
export const PROVIDERS: Provider[] = [
  {
    id: "code60",
    name: "Code60 Agent",
    logo: "code60",
    command: STANDARD_AGENT_COMMANDS.code60,
    guidance:
      "Built into Code60. Enter an OpenRouter API key to connect; Code60 keeps it in your system keychain and passes it only to this agent. Custom commands require external setup.",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    logo: "antigravity",
    command: STANDARD_AGENT_COMMANDS.antigravity,
    guidance:
      "Install Antigravity and sign in here. Complete Google sign-in, then paste its authorization code into this dialog. Custom commands require external setup.",
  },
  {
    id: "claude",
    name: "Claude",
    logo: "claude",
    command: STANDARD_AGENT_COMMANDS.claude,
    prerequisites: ["claude", "claude-agent-acp"],
    guidance:
      "Install Claude and its ACP adapter here, then choose Claude subscription or Anthropic Console browser sign-in. Paste the returned authorization code into this dialog. Custom commands require external setup.",
  },
  {
    id: "codex",
    name: "Codex",
    logo: "codex",
    command: STANDARD_AGENT_COMMANDS.codex,
    prerequisites: ["codex", "codex-acp"],
    guidance:
      "Use Install Codex and sign in, or Sign in to Codex, to connect from this dialog. Custom launch commands require their own external setup. Connecting may download the ACP adapter through npx.",
  },
  {
    id: "copilot",
    name: "Copilot",
    logo: "copilot",
    command: STANDARD_AGENT_COMMANDS.copilot,
    guidance:
      "Install Copilot and sign in here using the GitHub.com device code. Custom hosts and launch commands require external setup.",
  },
  {
    id: "droid",
    name: "Droid",
    logo: "droid",
    command: STANDARD_AGENT_COMMANDS.droid,
    guidance:
      "Install Droid and sign in here using Factory’s browser device-pairing flow. Custom commands require external setup.",
  },
  {
    id: "kiro",
    name: "Kiro",
    logo: "kiro",
    command: STANDARD_AGENT_COMMANDS.kiro,
    guidance:
      "Install Kiro and sign in here using its browser device flow. Organization policies may disable this flow. Custom enterprise settings require external setup.",
  },
  {
    id: "opencode",
    name: "OpenCode",
    logo: "opencode",
    command: STANDARD_AGENT_COMMANDS.opencode,
    guidance:
      "Install OpenCode here and connect ChatGPT or GitHub Copilot through browser sign-in. Existing model-provider credentials are reused; API keys and custom integrations require external setup.",
  },
];
export const commandIdentity = (command: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(command)).digest("hex");
export const providerDisplayName = (id: string) =>
  PROVIDERS.find((provider) => provider.id === id)?.name ?? id;

/** Discovery never executes the candidate. Absolute overrides remain authoritative. */
export async function executableExists(
  file: string,
  env: NodeJS.ProcessEnv,
  os: string = hostPlatform().os,
): Promise<boolean> {
  assertSupportedPlatform(os);
  if (file.includes("/") && !isAbsolute(file)) return false;
  // Windows finds a bare name through PATHEXT: `claude` is `claude.exe`, `npx` is `npx.cmd`.
  if (os === "win32" && !isAbsolute(file))
    return !/[\\/]/.test(file) && (await searchWindowsPath(file, env)) !== null;
  const candidates = isAbsolute(file)
    ? [file]
    : (environmentValue(env, "PATH") ?? "")
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, file));
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isFile()) {
        await access(candidate, constants.X_OK);
        return true;
      }
    } catch {
      /* next PATH entry */
    }
  }
  return false;
}
export async function detectProvider(
  id: string,
  command: Command,
  env: NodeJS.ProcessEnv,
  exists: (file: string) => Promise<boolean> = (file) => executableExists(file, env),
): Promise<void> {
  const provider = PROVIDERS.find((p) => p.id === id);
  if (!provider) throw new Error("Unknown agent");
  // The built-in agent ships inside Code60 and runs with its own Node.
  if (id === "code60" && commandIdentity(command) === commandIdentity(provider.command)) return;
  if (!(await exists(command[0])))
    throw new ProviderMissingError(`${provider.name} launch command`);
  // Overrides can launch standalone adapters, Node scripts, or private executables.
  if (
    commandIdentity(command) !== commandIdentity(provider.command) &&
    !/^npx(?:\.cmd|\.exe)?$/i.test(basename(command[0]))
  )
    return;
  if (
    provider.prerequisites &&
    !(await Promise.all(provider.prerequisites.map(exists))).some(Boolean)
  )
    throw new ProviderMissingError(provider.name);
}
