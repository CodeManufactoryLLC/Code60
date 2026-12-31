/**
 * Every surface of the deployed product that carries, or needs, a version (KB-GOV-006).
 *
 * This is data about versions, not the versions themselves: each entry names the file that defines
 * its version and a marker the test finds there, so contracts keep their import boundary and each
 * value stays defined once (VER-1.1.5). `test/versioned-surfaces.test.ts` checks every entry
 * against the code and fails when a new `*_VERSION`, `*_VERSIONS` or `*_FORMAT` constant is not
 * registered (VER-1.1.2).
 */

/** What a surface is (VER-1.2.1). */
type VersionedSurfaceKind =
  "release" | "wire" | "store" | "cache" | "external" | "content" | "footprint";

/**
 * How a surface is versioned: `semver` (the product), `equal` (one integer both ends match),
 * `range` (a list of accepted versions), `format` (an integer stamp inside stored data), `key`
 * (a cache key; any change rebuilds), `pinned` (a third party's release), `fingerprint` (a content
 * hash), `stable-id` (ids saved data refers to), or `none` (not versioned yet; see `gap`).
 */
type VersionedSurfaceScheme =
  "semver" | "equal" | "range" | "format" | "key" | "pinned" | "fingerprint" | "stable-id" | "none";

/** A repository file and a piece of text in it that locates the version. */
interface VersionSource {
  readonly file: string;
  readonly marker: string;
}

export interface VersionedSurface {
  /** Stable kebab-case id, used in release notes' Compatibility section (VER-2.1.5). */
  readonly id: string;
  readonly label: string;
  readonly kind: VersionedSurfaceKind;
  readonly scheme: VersionedSurfaceScheme;
  /** Programs or people outside the running build depend on it, so breaking it is major (VER-2.1.2). */
  readonly public: boolean;
  /** Where the version is defined; the first source is the canonical one. */
  readonly sources: readonly [VersionSource, ...VersionSource[]];
  /** What happens today when two sides disagree. */
  readonly mismatch: string;
  /** How the surface falls short of KB-GOV-006, until that is fixed (VER-1.1.3). */
  readonly gap?: string;
}

const source = (file: string, marker: string): VersionSource => ({ file, marker });

export const VERSIONED_SURFACES: readonly VersionedSurface[] = [
  // Release
  {
    id: "product",
    label: "Code60 release",
    kind: "release",
    scheme: "semver",
    public: true,
    sources: [
      source("package.json", '"version": '),
      source("src/core/version.ts", "CODE60_VERSION"),
      source("src/commuter/version.ts", "export const VERSION"),
    ],
    mismatch:
      "The updater offers only later versions by semver precedence, and a release build never moves to a prerelease.",
    gap: "src/commuter/version.ts reads package.json a second time and falls back to 0.0.0 instead of importing CODE60_VERSION.",
  },
  {
    id: "runtime-platform",
    label: "Node.js engine range",
    kind: "external",
    scheme: "range",
    public: true,
    sources: [source("package.json", '"node": ')],
    mismatch: "npm warns when the installed Node.js is outside the engines range.",
  },

  // Wire protocols between Code60's own processes
  {
    id: "gateway-protocol",
    label: "Browser UI to backend gateway protocol",
    kind: "wire",
    scheme: "equal",
    public: false,
    sources: [
      source("src/renderer/page-version.ts", "PAGE_VERSION"),
      source("src/bridge/gateway.ts", "pairingMode:"),
      source("src/bridge/gateway.ts", "internetPairingSchema"),
      source("src/bridge/gateway.ts", "desktopApprovalSchema"),
      source("src/gateway/internet-access.ts", "/api/email-pair"),
      source("src/gateway/internet-access.ts", "/api/live"),
      source("src/renderer/internet-stream.ts", "internetRequest"),
      source("vite.config.ts", "__CODE60_VERSION__"),
      source("src/gateway/server.ts", "buildMismatchMessage(version, CODE60_VERSION)"),
    ],
    mismatch:
      "The backend refuses to connect or pair a page built from another Code60 version (HTTP 409), and the page says to reload it, naming both versions.",
  },
  {
    id: "backend-management-protocol",
    label: "Desktop shell to backend management protocol",
    kind: "wire",
    scheme: "equal",
    public: true,
    sources: [
      source("src/shell/protocol.ts", "BACKEND_PROTOCOL_VERSION"),
      source("src/bridge/gateway.ts", "BACKEND_PROTOCOL_VERSION"),
      source("src/platform/management-client.ts", "value.version !== version"),
    ],
    mismatch:
      'A connection.json with another version is refused with "Backend connection is invalid. Restart Code60."',
    gap: "Matched exactly, though a shell can meet a backend from another install; it needs an accepted range (VER-3.2.1) and a message naming both versions (VER-8.1.1).",
  },
  {
    id: "automation-protocol",
    label: "Automation socket protocol",
    kind: "wire",
    scheme: "equal",
    public: true,
    sources: [
      source("src/contracts/automation.ts", "AUTOMATION_PROTOCOL_VERSION"),
      source("src/automation/protocol.ts", "AUTOMATION_PROTOCOL_VERSION"),
    ],
    mismatch:
      'A client that receives another `v` fails with a `version` error, "Scheduler protocol mismatch."; a request with another `v` fails envelope validation.',
    gap: "Accepts exactly one version, and the error names neither version; outside callers need a declared range (VER-3.2.1).",
  },
  {
    id: "code60-mcp-server",
    label: "Code60 MCP server and its tool set",
    kind: "wire",
    scheme: "range",
    public: true,
    sources: [source("src/application/mcp-server.ts", "MCP_PROTOCOL_VERSIONS")],
    mismatch:
      "The MCP revision is negotiated; serverInfo reports the product version. Tool set changes are invisible to clients.",
    gap: "Tool names and input schemas have no version and no snapshot check (VER-3.2.2).",
  },
  {
    id: "dev-telemetry",
    label: "Contributor telemetry records",
    kind: "wire",
    scheme: "equal",
    public: false,
    sources: [source("src/contracts/dev-telemetry.ts", "DEV_TELEMETRY_VERSION")],
    mismatch: "Records with another version fail validation.",
  },

  // External protocols and pins (CON-7.1.1 to CON-7.1.5)
  {
    id: "acp-protocol",
    label: "Agent Client Protocol",
    kind: "external",
    scheme: "range",
    public: true,
    sources: [
      source("src/contracts/compatibility.ts", "ACP_PROTOCOL_VERSIONS"),
      source("src/agents/acp-client.ts", "ACP_PROTOCOL_VERSION"),
    ],
    mismatch:
      "An initialize answer outside the accepted list fails with a message naming the agent's version and the supported ones.",
  },
  {
    id: "mcp-protocol",
    label: "Model Context Protocol revisions",
    kind: "external",
    scheme: "range",
    public: true,
    sources: [
      source("src/contracts/compatibility.ts", "MCP_PROTOCOL_VERSIONS"),
      source("src/contracts/compatibility.ts", "MCP_PROTOCOL_VERSION"),
    ],
    mismatch:
      "The server answers with the client's revision when listed and the newest otherwise; HTTP transports send MCP-Protocol-Version.",
  },
  {
    id: "github-rest-api",
    label: "GitHub REST API",
    kind: "external",
    scheme: "pinned",
    public: false,
    sources: [source("src/contracts/compatibility.ts", "GITHUB_REST_API_VERSION")],
    mismatch: "Sent as X-GitHub-Api-Version on every request.",
  },
  {
    id: "acp-adapters",
    label: "Pinned ACP adapter releases",
    kind: "external",
    scheme: "pinned",
    public: false,
    sources: [source("src/contracts/compatibility.ts", "ACP_ADAPTER_PINS")],
    mismatch: "Stored legacy adapter commands are migrated to the pinned command.",
  },
  {
    id: "managed-providers",
    label: "Managed provider CLI archives",
    kind: "external",
    scheme: "pinned",
    public: false,
    sources: [source("src/application/provider-artifacts.ts", "PROVIDER_RELEASES")],
    mismatch:
      "Code60 installs newer pinned releases alongside older private copies and leaves system CLIs alone.",
  },
  {
    id: "managed-codex",
    label: "Managed Codex release",
    kind: "external",
    scheme: "pinned",
    public: false,
    sources: [source("src/application/codex-provider.ts", "MANAGED_CODEX_VERSION")],
    mismatch:
      "Code60 upgrades earlier managed Codex packages to this pin in a separate private directory.",
    gap: "Defined outside src/application/provider-artifacts.ts, where CON-7.1.2 puts provider release pins.",
  },

  // Stored data
  {
    id: "project-database",
    label: "Code60 database (projects, commands, prompt templates)",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [
      source("src/application/projects.ts", "export const SCHEMA"),
      source("src/application/setup-database.ts", "created by a newer version of Code60"),
    ],
    mismatch:
      "A newer schema is refused as created by a newer version of Code60; older schemas are migrated forward.",
    gap: "No copy is kept before a migration, so going back to an older release loses the database (VER-4.2.3).",
  },
  {
    id: "plugin-tables",
    label: "Plugin tables in the Code60 database",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [
      source("src/application/plugins/store.ts", ":schema`"),
      source("src/application/plugins/campaigns/store.ts", "CAMPAIGNS_MIGRATIONS"),
    ],
    mismatch:
      "Newer plugin data is refused; older data is migrated by the plugin's ordered scripts. The tables of the removed specs, tasks and Factory plugins stay in the database, unread. Those of workstreams, the unreleased name of campaigns, are renamed together with their folders.",
  },
  {
    id: "review-store",
    label: "Project chat and Relay review metadata",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/bridge/reviews.ts", "REVIEW_FORMAT"),
      source("src/application/reviews.ts", "format: REVIEW_FORMAT"),
    ],
    mismatch:
      "Format 1 is read unchanged and upgraded on the next save. Older builds cannot read format 2. Newer formats are refused without rewriting the review.",
  },
  {
    id: "run-records",
    label: "Run records (.code60/runs run.json and events.jsonl)",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [
      source("src/core/version.ts", "RUN_RECORD_FORMAT"),
      source("src/core/records.ts", "was created by a newer version of Code60"),
    ],
    mismatch:
      "A newer run.json is refused; unknown event types are skipped; records are written in the lowest format that fits. Formats 3 to 7 were only written for workflows, which were removed; their records stay readable.",
  },
  {
    id: "message-envelopes",
    label:
      "Message envelopes on prompt events and in the helper ledger (helper-turns), and the delivered texts they name (_blobs)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/contracts/agent-message.ts", "AGENT_MESSAGE_VERSION"),
      source("src/core/records.ts", "BLOBS_DIRECTORY"),
    ],
    mismatch:
      "An envelope this version cannot read is dropped and its prompt stays readable; a helper turn that cannot be read is skipped; a delivered text is named by its sha256, so it never changes.",
  },
  {
    id: "memory-database",
    label: "Memory database (memory.sqlite)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/memory-store.ts", "PRAGMA user_version")],
    mismatch: "A newer database is refused; older ones are migrated forward.",
    gap: "Uses PRAGMA user_version instead of code60_meta keys (VER-4.1.2).",
  },
  {
    id: "usage-database",
    label: "Usage history (usage.sqlite)",
    kind: "store",
    scheme: "none",
    public: false,
    sources: [source("src/usage/usage-store.ts", "CREATE TABLE IF NOT EXISTS usage_turns")],
    mismatch:
      "Rows carry version 1 and the estimator version, but nothing checks the database schema.",
    gap: "No schema stamp on the database (VER-4.1.1).",
  },
  {
    id: "codebase-index-database",
    label: "Codebase index database (index.sqlite)",
    kind: "store",
    scheme: "none",
    public: false,
    sources: [source("src/application/codebase-store.ts", "ALTER TABLE repositories ADD COLUMN")],
    mismatch: "Missing columns are added when the database opens; nothing refuses a newer schema.",
    gap: "No schema stamp on the database (VER-4.1.1, VER-4.2.1).",
  },
  {
    id: "heartbeat-state",
    label: "Heartbeat state",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/heartbeat.ts", "HEARTBEAT_STATE_FORMAT")],
    mismatch: "Formats 1–3 migrate to minute-based retention. Unknown formats fail validation.",
  },
  {
    id: "debugger-state",
    label: "Debugger state",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/debugger.ts", "DEBUG_STATE_FORMAT")],
    mismatch:
      "Formats 1 to 8 are migrated to 9, which leaves out cases about removed workflows and specs; formats 1 to 7 start with automatic Debugger reports off. A newer format is refused.",
  },
  {
    id: "automation-state",
    label: "Scheduler state (background jobs and conversation schedules)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/automation.ts", "AUTOMATION_STATE_FORMAT")],
    mismatch:
      "Formats 1 to 3 are migrated to 4, which removes workflow jobs, keeping their names until the person is told, and the Factory lines a schedule watched. A copy of the older file is kept. A newer format is refused.",
  },
  {
    id: "alerts",
    label: "Alert store",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/alerts.ts", "ALERT_SCHEMA_VERSION")],
    mismatch:
      "Records in another format fail validation. Alerts about removed workflows and specs are left out when the file is read.",
  },
  {
    id: "mailbox-store",
    label: "Conversation mailboxes (mailbox.sqlite)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/mailbox.ts", "MAILBOX_STORE_FORMAT")],
    mismatch: "A newer format is refused unchanged; mail is refused until Code60 is updated.",
  },
  {
    id: "held-mail",
    label: "Worker results the mailbox refused for now (held-mail.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/mail/held-mail.ts", "HELD_MAIL_FORMAT")],
    mismatch:
      "A file that does not parse, or of a newer format, is moved aside under another name with a warning; what it held is not posted. One that could not be read is left in place, and results held while it stays unread last only until Code60 stops.",
  },
  {
    id: "mail-upgrade",
    label: "Waiting work moved into the mailboxes (mail-upgrade.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/mail/upgrade.ts", "MAIL_UPGRADE_FORMAT")],
    mismatch:
      "A newer or unreadable record is left unchanged and nothing is marked as moved; waiting feedback still goes under its route's own key.",
  },
  {
    id: "custom-agents",
    label: "Custom assistants (agents.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/custom-agent-store.ts", "FORMATS = [1, 2, 3, 4, 5, 6]")],
    mismatch:
      "Format 1 is read as it is; format 3, written once an assistant belongs to a campaign, adds it. Format 4, written once an archived assistant has its archive time, adds that. Format 5, written once an assistant is paused or has its own model, adds those. Format 6, written while a campaign has a side chat, adds its kind, agent handle and title source. Format 2, never released, called a campaign a workstream and is read as format 3. A newer format is refused and left unchanged.",
  },
  {
    id: "mcp-configuration",
    label: "MCP server configuration (mcp.json)",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [source("src/contracts/mcp-connectors.ts", "version: z.literal(1)")],
    mismatch: "A document with another version fails validation with a fixed error.",
  },
  {
    id: "mcp-runtime-state",
    label: "MCP approvals and receipts",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/mcp-runtime.ts", "version: z.literal(1)")],
    mismatch: "State with another version fails validation.",
  },
  {
    id: "mcp-authentication",
    label: "MCP authentication grants",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/mcp-authentication.ts", "version: z.literal(1)")],
    mismatch: "An index with another version fails validation.",
  },
  {
    id: "github-sign-in-file",
    label: "GitHub sign-in kept in a Code60 container's private storage (github/sign-in.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/github-sign-in-file.ts", "GITHUB_SIGN_IN_FORMAT")],
    mismatch:
      "A file in another format is reported as a rejected sign-in and never sent; a newer one is never changed, and signing in again is refused until the person removes it.",
  },
  {
    id: "user-keymap",
    label: "User keyboard shortcuts",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [source("src/contracts/keybindings.ts", "emptyUserKeymap")],
    mismatch: "A keymap with another version fails validation.",
  },
  {
    id: "renderer-palettes",
    label: "Light and dark color themes in browser storage",
    kind: "store",
    scheme: "key",
    public: false,
    sources: [source("src/renderer/appearance.ts", "code60.palette.v1.")],
    mismatch: "Each missing or unknown theme falls back to Code60 for that mode only.",
  },
  {
    id: "renderer-saved-views",
    label: "Saved filters and Mission Control layouts in browser storage",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/renderer/saved-filters.ts", "version: 1"),
      source("src/renderer/mission-control-layout.ts", "version: 1"),
    ],
    mismatch: "Saved filters in another version fall back to an empty library with an error.",
  },
  {
    id: "desktop-preferences",
    label: "Remembered preferences (desktop.json)",
    kind: "store",
    scheme: "none",
    public: false,
    sources: [source("src/application/preferences.ts", "modelDefaults ?? { version: 1")],
    mismatch: "Only some fields (model defaults, keymap, agent setup) carry their own version.",
    gap: "No format stamp for the file as a whole (VER-4.1.1).",
  },
  {
    id: "shell-preferences",
    label: "Desktop shell preferences (shell-preferences.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/shell/preferences.ts", "SHELL_PREFERENCES_FORMAT")],
    mismatch:
      "A file in another format is read as the defaults, so automatic update checks stay off.",
  },
  {
    id: "user-config",
    label: "User configuration (config.json)",
    kind: "store",
    scheme: "none",
    public: true,
    sources: [source("src/core/config.ts", "configFile")],
    mismatch: "None: the file is parsed as the running build's schema.",
    gap: "No format stamp on a file users edit by hand (VER-4.1.1).",
  },
  {
    id: "gateway-settings",
    label: "Gateway settings (settings.json)",
    kind: "store",
    scheme: "none",
    public: false,
    sources: [source("src/bridge/gateway.ts", "gatewaySettingsSchema = z.strictObject")],
    mismatch:
      "The schema is strict, so an older Code60 rejects a file a newer one wrote with a new field.",
    gap: "No format stamp (VER-4.1.1, VER-4.1.5).",
  },
  {
    id: "last-port",
    label: "Last loopback port (last-port.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/bridge/gateway.ts", "LAST_PORT_FORMAT"),
      source("src/gateway/last-port.ts", "format > LAST_PORT_FORMAT"),
    ],
    mismatch:
      "A file from a newer Code60 is left untouched and the backend binds an ephemeral port; a damaged file is replaced.",
  },
  {
    id: "lan-devices",
    label: "Remembered Remote Access devices (lan-devices.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/bridge/web-server.ts", "LAN_DEVICES_FORMAT"),
      source("src/gateway/lan-devices.ts", "format > LAN_DEVICES_FORMAT"),
    ],
    mismatch:
      "A file from a newer Code60 is left untouched and its devices must pair with a code again; an unreadable file is kept until Forget all replaces it.",
  },
  {
    id: "lan-device-credential",
    label: "Remembered Remote Access device credential in browser storage",
    kind: "store",
    scheme: "key",
    public: false,
    sources: [source("src/renderer/browser-client.ts", '"code60.lanDevice.v1"')],
    mismatch:
      "A page reading another key finds no credential and asks for a pairing code; a credential the backend no longer knows is removed.",
  },
  {
    id: "chat-state",
    label: "Chat working state (.code60/state.jsonl)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/application/chat-state-store.ts", "CHAT_STATE_FORMAT"),
      source("src/application/chat-state-store.ts", "entry.format > CHAT_STATE_FORMAT"),
    ],
    mismatch:
      "A line written by a newer Code60 leaves the record unreadable and unchanged, and the chat is told its working state is unavailable; line types a reader does not know are skipped.",
  },
  {
    id: "chat-images",
    label: "Project chat metadata and Undo checkpoints",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/bridge/task-context.ts", "format: z.literal([1, 2, 3, 4])"),
      source("src/application/chat-checkpoints.ts", "format: z.literal([1, 2])"),
    ],
    mismatch:
      "Format 2 carries queued images or private checkpoint blob references. Chat format 3 adds when an archived chat was archived, and format 4 a queued answer to a card. Read earlier formats, preserve unknown formats.",
  },
  {
    id: "relay-queue",
    label: "Queued Relay messages (queue.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/message-queue.ts", "format: z.literal([1, 2, 3])")],
    mismatch:
      "Format 2 carries queued images and format 3 a queued answer to a card. Earlier formats remain readable. An unreadable queue is preserved and reported.",
  },
  {
    id: "chat-goals",
    label: "Goals Relay and Custom Assistants saved before schedules (goals.json, read once)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("src/application/goal-migration.ts", "GOALS_FILE_FORMAT")],
    mismatch:
      "Read once to move its goals into schedules, then renamed to goals.json.migrated; a file in another format is preserved and reported.",
  },
  {
    id: "worker-queues",
    label: "Worker queues (worker-queues.json)",
    kind: "store",
    scheme: "none",
    public: false,
    sources: [source("src/application/host-runs.ts", '"worker-queues.json"')],
    mismatch: "Not checked.",
    gap: "No format stamp found in the owning module (VER-4.1.1).",
  },

  // Derived caches
  {
    id: "codebase-index",
    label: "Codebase search index",
    kind: "cache",
    scheme: "key",
    public: false,
    sources: [
      source("src/search/codebase-chunker.ts", "CODEBASE_CHUNKER"),
      source("src/application/codebase-store.ts", "CODEBASE_MODEL_IDENTITY"),
    ],
    mismatch:
      "A repository indexed with another model or chunker has its index state reset, so it is indexed again.",
  },
  {
    id: "embedding-model",
    label: "Bundled embedding model and ONNX runtime",
    kind: "cache",
    scheme: "key",
    public: false,
    sources: [
      source("src/application/embedding-model-info.ts", "BUNDLED_EMBEDDING_MODEL"),
      source("src/application/inference-versions.ts", "INFERENCE_VERSIONS"),
    ],
    mismatch: "Part of each index key, so a model change invalidates both indexes.",
  },

  // Content and identifiers
  {
    id: "self-knowledge-catalog",
    label: "Self-knowledge catalog given to agents",
    kind: "content",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/knowledge.ts", "KNOWLEDGE_SCHEMA_VERSION")],
    mismatch: "The schema version is stamped on the catalog agents read.",
  },
  {
    id: "usage-estimates",
    label: "Usage estimates",
    kind: "content",
    scheme: "format",
    public: false,
    sources: [source("src/contracts/usage.ts", "USAGE_ESTIMATOR_VERSION")],
    mismatch: "Each estimate stores the estimator version that produced it.",
  },
  {
    id: "prompts",
    label: "Prompts Code60 sends to models",
    kind: "content",
    scheme: "fingerprint",
    public: false,
    sources: [source("src/contracts/prompt-catalog.ts", "PROMPT_CATALOG")],
    mismatch:
      "Eval records hold each prompt's fingerprint, and a changed prompt makes its records stale. A run's prompt events name the fingerprint of every catalogued part they delivered (VER-6.1.1).",
  },
  {
    id: "saved-ids",
    label: "Ids saved data refers to (commands, plugins, pages)",
    kind: "content",
    scheme: "stable-id",
    public: true,
    sources: [
      source("src/contracts/commands.ts", "BUILTIN_COMMANDS"),
      source("src/contracts/plugins/index.ts", "PLUGIN_IDS"),
      source("src/contracts/navigation.ts", "export const pages"),
    ],
    mismatch: "A renamed id silently stops matching keymaps, templates and saved filters.",
    gap: "No check that ids stay stable or that renames keep an alias (VER-6.1.2).",
  },

  // Footprint on the user's machine and repositories
  {
    id: "data-directory",
    label: "Data directory layout",
    kind: "footprint",
    scheme: "none",
    public: true,
    sources: [source("src/platform/code60-paths.ts", "export function code60Paths")],
    mismatch:
      "A moved path is not found, so data appears lost; Docker users keep this layout in a volume.",
    gap: "Layout is unversioned (VER-7.1.1).",
  },
  {
    id: "campaign-folders",
    label: "Campaign folders and task files (.code60_workspace/Campaigns)",
    kind: "footprint",
    scheme: "format",
    public: true,
    sources: [
      source("src/contracts/plugins/campaigns.ts", "CAMPAIGN_TASK_FORMAT"),
      source("src/application/plugins/campaigns/files.ts", '"Campaigns"'),
    ],
    mismatch:
      "A task written in a newer format is listed as unreadable and left unchanged. Unknown fields in a task are kept.",
  },
  {
    id: "repository-footprint",
    label: "Repository footprint (.code60/, .code60_workspace, code60/* branches, refs/code60/*)",
    kind: "footprint",
    scheme: "none",
    public: true,
    sources: [
      source("src/core/index.ts", '".code60", "runs"'),
      source("src/core/orchestrator.ts", "branch: `code60/"),
      source("src/git/tasks.ts", "refs/code60/tasks/"),
    ],
    mismatch:
      "Maintenance finds Code60 worktrees by branch name, so a renamed convention leaves old ones behind.",
    gap: "Naming is unversioned (VER-7.1.1, VER-7.1.2).",
  },
  {
    id: "server-devices",
    label: "Server enrollments (server-devices.json)",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [
      source("src/bridge/web-server.ts", "serverDevicesFileSchema"),
      source("src/bridge/web-server.ts", "LAN_DEVICES_FORMAT"),
      source("src/gateway/lan-devices.ts", "server-devices.json"),
    ],
    mismatch:
      "A changed operator key or origin retires enrollments. Newer files stay untouched and require session-only pairing.",
  },
  {
    id: "server-device-cookie",
    label: "Server device cookie for the dedicated HTTPS host and port",
    kind: "store",
    scheme: "key",
    public: false,
    sources: [source("src/gateway/server-access.ts", "__Host-code60-v1-")],
    mismatch: "A different version or port needs fresh enrollment.",
  },
  {
    id: "server-operator-access",
    label: "Signed Server access commands and JSON replies",
    kind: "wire",
    scheme: "equal",
    public: true,
    sources: [
      source("src/gateway/server-access.ts", "SERVER_ACCESS_VERSION"),
      source("src/gateway/container.ts", "signedCommand(key, challenge, action)"),
    ],
    mismatch:
      "The CLI and gateway ship together. A different command version or invalid proof is rejected.",
  },
  {
    id: "server-portable-storage",
    label: "Server volume ownership, lifecycle receipts and administrative responses",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [source("docker/server/storage.mjs", "CONTROL_FORMAT = 1")],
    mismatch: "Refuse startup. Use the matching image to export into new storage.",
  },
  {
    id: "server-portable-bundle",
    label: "Encrypted portable Server bundle and inventory",
    kind: "store",
    scheme: "format",
    public: true,
    sources: [source("docker/server/bundle.mjs", "BUNDLE_FORMAT = 1")],
    mismatch:
      "Reject before installing. Verify with the exporting image and restore a compatible backup.",
  },
  {
    id: "cloud-operator-catalog",
    label: "Private Server fleet catalog and provisioning plans",
    kind: "store",
    scheme: "format",
    public: false,
    sources: [source("docker/server/cloud/operator.mjs", "const format = 1")],
    mismatch: "Stop before changing the installation. Use the operator that wrote the catalog.",
  },
  {
    id: "cloud-enrollment",
    label: "Private owner enrollment request",
    kind: "wire",
    scheme: "equal",
    public: false,
    sources: [source("docker/server/cloud/operator.mjs", "const format = 1")],
    mismatch: "Deny the request. Use a matching client, origin and installation identity.",
  },
  {
    id: "server-aws-template",
    label: "Code60 Server AWS launch parameters, outputs and release URL",
    kind: "footprint",
    scheme: "format",
    public: true,
    sources: [
      source("docker/server/aws/template.mjs", "templateVersion = 2"),
      source("docker/server/aws/release.mjs", "function assets"),
      source("src/renderer/aws-launch.ts", "function quickCreate"),
    ],
    mismatch:
      "Use the release-specific S3 object and digest. Validate changes before updating the single writer.",
  },
  {
    id: "server-preview-images",
    label: "Private Server runtime and HTTPS proxy",
    kind: "external",
    scheme: "pinned",
    public: true,
    sources: [
      source("docker/server/Dockerfile", "FROM mjholliday/code60:"),
      source("docker/server/compose.yaml", "image: nginx:"),
      source("docker/server/remote.yaml", "image: caddy:"),
    ],
    mismatch: "Docker refuses images that do not match the published digests.",
  },
  {
    id: "environment-variables",
    label: "User-facing CODE60_* environment variables",
    kind: "footprint",
    scheme: "none",
    public: true,
    sources: [
      source("src/gateway/container.ts", "CODE60_WORKSPACE_ROOTS"),
      source("docker/server/compose.yaml", "CODE60_SERVER:"),
    ],
    mismatch: "A renamed variable is silently ignored.",
    gap: "Unversioned; no deprecation path for renamed variables (VER-7.1.1).",
  },
];
