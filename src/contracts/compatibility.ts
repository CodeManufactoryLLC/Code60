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
 * The `openspec` command release the OpenSpec plugin was tested with. Code60 never installs it;
 * it runs the user's own copy, so other releases may work but are not tested.
 */
export const OPENSPEC_TESTED_VERSION = "1.14.2";
