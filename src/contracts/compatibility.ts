/**
 * Protocol versions and pinned third-party adapters Code60 is compatible with.
 * The compatibility matrix and its tests read these values; change them here only.
 */

/** MCP protocol revisions Code60 accepts as server and client; the last one is preferred. */
export const MCP_PROTOCOL_VERSIONS = [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
] as const;
export const MCP_PROTOCOL_VERSION = "2025-11-25";

/** ACP protocol versions the Code60 client accepts in an agent's initialize response. */
export const ACP_PROTOCOL_VERSIONS: readonly number[] = [1];

/** GitHub REST API version the GitHub integration requests in `X-GitHub-Api-Version`. */
export const GITHUB_REST_API_VERSION = "2022-11-28";

/**
 * Oldest Git Code60 runs. Worktree inventory and removal use `git worktree list --porcelain -z`,
 * which Git added in 2.36; an older Git fails them, so cleanup of a finished worktree fails too.
 */
export const MINIMUM_GIT_RELEASE = "2.36.0";

/** The numeric release in `git --version` output (`git version 2.47.0.windows.1`), if any. */
export function parseGitVersion(output: string): readonly [number, number, number] | null {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/**
 * Whether `git --version` output names a release at or above the minimum. Output that carries
 * no version number returns `null`: that says nothing about the release, so it is not a failure.
 */
export function gitVersionSupported(output: string): boolean | null {
  const found = parseGitVersion(output);
  const minimum = parseGitVersion(MINIMUM_GIT_RELEASE);
  if (!found || !minimum) return null;
  for (let index = 0; index < 3; index++) {
    const have = found[index] ?? 0;
    const need = minimum[index] ?? 0;
    if (have !== need) return have > need;
  }
  return true;
}

/** Exact releases of the bundled MCP servers, run with `npx`. `mcp.default.json` repeats them. */
export const BUNDLED_MCP_PACKAGES = {
  playwright: "@playwright/mcp@0.0.84",
  context7: "@upstash/context7-mcp@4.5.1",
} as const;

/** Exact ACP adapter releases launched by the standard Claude and Codex commands. */
export const ACP_ADAPTER_PINS = {
  claude: { package: "@agentclientprotocol/claude-agent-acp", version: "0.110.1" },
  // 2.12.0 is the newest release built for the managed @openai/codex 0.171.x; 2.12.1 needs 0.172.
  codex: { package: "@agentclientprotocol/codex-acp", version: "2.12.0" },
} as const;
export type PinnedAdapter = keyof typeof ACP_ADAPTER_PINS;

/** Standard launch command for a pinned adapter. */
export const pinnedAdapterCommand = (id: PinnedAdapter): readonly [string, ...string[]] => [
  "npx",
  "-y",
  `${ACP_ADAPTER_PINS[id].package}@${ACP_ADAPTER_PINS[id].version}`,
];

/** Unpinned standard commands from earlier releases, kept only to migrate saved setups. */
export const LEGACY_ADAPTER_COMMANDS: Readonly<Record<PinnedAdapter, readonly string[]>> = {
  claude: ["npx", "-y", ACP_ADAPTER_PINS.claude.package],
  codex: ["npx", "-y", ACP_ADAPTER_PINS.codex.package],
};

/** Returns the pinned standard command when `command` is a legacy unpinned standard command. */
export function migrateLegacyAdapterCommand(
  id: string,
  command: readonly [string, ...string[]],
): readonly [string, ...string[]] {
  if (!Object.hasOwn(LEGACY_ADAPTER_COMMANDS, id)) return command;
  const legacy = LEGACY_ADAPTER_COMMANDS[id as PinnedAdapter];
  return legacy.length === command.length && legacy.every((part, index) => part === command[index])
    ? pinnedAdapterCommand(id as PinnedAdapter)
    : command;
}

/**
 * Where Code Mode stands for one provider.
 * - `on`: the provider passed the Code Mode smoke run (`npm run test:code-mode:live -- --provider
 *   <id>`), so its chats and workers receive the script server in place of their connectors.
 * - `own`: the harness already puts every server behind a Code Mode of its own, so it keeps
 *   direct servers.
 * - `unverified`: no passing smoke run is recorded yet, so it keeps direct servers.
 */
export type CodeModeSupport = "on" | "own" | "unverified";

/**
 * Code Mode per catalog provider. The compatibility matrix states these values and its test
 * reads them; move a provider to `on` only with a passing smoke run for its pinned release.
 */
export const CODE_MODE_SUPPORT: Readonly<Record<string, CodeModeSupport>> = {
  code60: "on",
  antigravity: "unverified",
  claude: "unverified",
  codex: "unverified",
  copilot: "unverified",
  droid: "unverified",
  kiro: "unverified",
  opencode: "own",
};

/** Whether a provider's sessions get Code Mode. A provider outside the catalog never does. */
export const codeModeApplies = (provider: string): boolean =>
  Object.hasOwn(CODE_MODE_SUPPORT, provider) && CODE_MODE_SUPPORT[provider] === "on";
