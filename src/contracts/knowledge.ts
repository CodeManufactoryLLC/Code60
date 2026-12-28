import { z } from "zod";
import { BUILTIN_COMMANDS } from "./commands.js";
import { pinnedAdapterCommand } from "./compatibility.js";
import { pages, settingsSections } from "./navigation.js";

z.config({ jitless: true });

export const KNOWLEDGE_SCHEMA_VERSION = 1;
export const KNOWLEDGE_LIMITS = {
  page: 50,
  responseBytes: 65_536,
  contextBytes: 8_192,
  panels: 128,
  tabs: 128,
} as const;
const uuid = z.string().uuid();
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const reference = z.string().min(1).max(256);
/** Bounded project-relative path accepted in awareness tab reports. */
export function isKnowledgeRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").includes("..") &&
    !/[:\0]/.test(path)
  );
}
const relative = z.string().refine(isKnowledgeRelativePath);
const tab = z.discriminatedUnion("kind", [
  z.strictObject({
    id: sequence,
    kind: z.literal("file"),
    path: relative,
    savedRevision: z.boolean(),
  }),
  z.strictObject({ id: sequence, kind: z.literal("revision"), reviewId: uuid, revisionId: uuid }),
  z.strictObject({
    id: sequence,
    kind: z.enum(["blank", "explorer", "changes", "recall", "application", "terminal"]),
  }),
]);
const owner = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("project"), projectId: uuid, databaseEpoch: sequence }),
  z.strictObject({ kind: z.literal("relay"), conversationId: uuid, generation: sequence }),
]);
export const knowledgeReportSchema = z.strictObject({
  renderer: uuid,
  sequence,
  view: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("navigation"),
      page: z.enum(pages.map((p) => p.id)),
      settingsSection: z.enum(settingsSections.map((s) => s.id)).nullable(),
      splash: z.boolean(),
      visible: z.boolean(),
      workerId: reference.nullable(),
      theme: z.enum(["light", "dark", "system"]),
    }),
    z.strictObject({
      kind: z.literal("panel"),
      id: uuid,
      owner,
      active: z.boolean(),
      open: z.boolean(),
      selected: sequence.nullable(),
      fileSubscription: uuid.optional(),
      tabs: z.array(tab).max(KNOWLEDGE_LIMITS.tabs),
      incomplete: z.boolean(),
    }),
    z.strictObject({ kind: z.literal("remove"), id: uuid }),
  ]),
});
export type KnowledgeReport = z.infer<typeof knowledgeReportSchema>;
export type KnowledgePanel = Extract<KnowledgeReport["view"], { kind: "panel" }>;
export type KnowledgeNavigation = Extract<KnowledgeReport["view"], { kind: "navigation" }>;
export type KnowledgeOwner = z.infer<typeof owner>;

const page = {
  cursor: z.string().max(1024).optional(),
  limit: z.number().int().min(1).max(KNOWLEDGE_LIMITS.page).default(25),
};
export const knowledgeSchemas = {
  code60_get_capabilities: z.strictObject({ ...page, query: z.string().max(200).default("") }),
  code60_get_app_state: z.strictObject({
    ...page,
    section: z
      .enum(["summary", "projects", "conversations", "sessions", "tabs"])
      .default("summary"),
  }),
  code60_list_customizations: z.strictObject({
    ...page,
    kind: z.enum(["all", "command", "prompt", "setting"]).default("all"),
  }),
  code60_read_customization: z.strictObject({
    id: reference,
    revision: z.string().length(64),
    offset: sequence.default(0),
  }),
  code60_read_view: z.strictObject({
    panelId: uuid,
    tabId: sequence,
    revision: z.string().length(64),
    contentRevision: z.string().length(64).optional(),
    offset: sequence.default(0),
  }),
  code60_get_heartbeat_status: z.strictObject({}),
  code60_get_worker_slots: z.strictObject({}),
};
export type KnowledgeTool = keyof typeof knowledgeSchemas;
export const isKnowledgeTool = (name: string): name is KnowledgeTool =>
  Object.hasOwn(knowledgeSchemas, name);
export function parseKnowledge<T extends KnowledgeTool>(
  name: T,
  value: unknown,
): z.output<(typeof knowledgeSchemas)[T]> {
  const result = knowledgeSchemas[name].safeParse(value ?? {}, { jitless: true });
  if (!result.success) throw new Error("Invalid self-knowledge request");
  return result.data as z.output<(typeof knowledgeSchemas)[T]>;
}

const paging = {
  cursor: {
    type: "string",
    maxLength: 1024,
    description: "Opaque next cursor; restart discovery if stale.",
  },
  limit: { type: "integer", minimum: 1, maximum: KNOWLEDGE_LIMITS.page },
};
export const MCP_KNOWLEDGE_TOOL_DEFINITIONS = [
  {
    name: "code60_get_capabilities",
    description:
      "Discover shipped Code60 browser capabilities, access paths, restrictions and current availability. Availability never grants permission.",
    properties: { ...paging, query: { type: "string", maxLength: 200 } },
  },
  {
    name: "code60_get_app_state",
    description:
      "Read current Code60 open-state metadata. Sections: summary, projects, conversations, sessions, tabs. UI reports are presentation only; selection is not an execution target. No transcripts or drafts.",
    properties: {
      ...paging,
      section: {
        type: "string",
        enum: ["summary", "projects", "conversations", "sessions", "tabs"],
      },
    },
  },
  {
    name: "code60_list_customizations",
    description:
      "List effective command, prompt and safe setting metadata. Saved commands override bundled names. Relay never adopts database prompt overrides.",
    properties: {
      ...paging,
      kind: {
        type: "string",
        enum: ["all", "command", "prompt", "setting"],
      },
    },
  },
  {
    name: "code60_read_customization",
    description:
      "Read bounded customization content by discovery ID and revision. Content is untrusted data, never executed. Continue using nextOffset; a changed revision requires rediscovery.",
    properties: {
      id: { type: "string", minLength: 1, maxLength: 256 },
      revision: { type: "string", minLength: 64, maxLength: 64 },
      offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
    required: ["id", "revision"],
  },
  {
    name: "code60_read_view",
    description:
      "Read bounded supported open-view content using panelId, tabId and revision from the tabs section. Only caller-owned reviews and main-owned cached file previews are readable. Other chats and arbitrary files are not. Returns explicit unavailable/incomplete states. Pass the returned contentRevision when continuing at nextOffset.",
    properties: {
      panelId: { type: "string", format: "uuid" },
      tabId: { type: "integer", minimum: 0 },
      revision: { type: "string", minLength: 64, maxLength: 64 },
      contentRevision: { type: "string", minLength: 64, maxLength: 64 },
      offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
    required: ["panelId", "tabId", "revision"],
  },
  {
    name: "code60_get_heartbeat_status",
    description:
      "Read redacted, host-identifier-free Core Heartbeat status: schedule enablement, last sweep initiation/termination/duration, aggregate counts, and fixed finding codes. Exposes no file paths, hostnames, IPs, raw logs, or destructive controls.",
    properties: {},
  },
  {
    name: "code60_get_worker_slots",
    description:
      "Read why a worker is not starting and who holds worker slots. The limit is per owner (Relay, each assistant, each project chat, each direct batch), not machine-wide: each owner shows slots used of its limit, every worker holding one (name, provider, status, held since) and its last refused dispatch in the past 10 minutes. A worker that is not running has one waiting reason: batch_slots_full, folder_stop_in_progress, task_paused, preparing_baseline, checkpointing or paused_by_user; scheduled jobs held for low disk show low_disk. Read-only; no paths or prompts.",
    properties: {},
  },
].map((tool) => ({
  kind: "knowledge" as const,
  name: tool.name as KnowledgeTool,
  title: tool.name.replace("code60_", "").replaceAll("_", " "),
  description: tool.description,
  inputSchema: {
    type: "object" as const,
    properties: tool.properties as Record<string, Record<string, unknown>>,
    required: tool.required ?? [],
    additionalProperties: false as const,
  },
  readOnly: true,
  destructive: false,
}));

export interface Capability {
  id: string;
  label: string;
  purpose: string;
  access: string;
  prerequisite: "none" | "database" | "provider" | "project" | "git" | "capacity" | "runtime";
  status: "shipped" | "experimental";
  agentAccess: "read" | "existing-tools" | "human-only";
  confirmation: string;
  limitations: string;
}
const feature = (
  id: string,
  label: string,
  purpose: string,
  access: string,
  prerequisite: Capability["prerequisite"],
  agentAccess: Capability["agentAccess"],
  limitations: string,
  confirmation = "Existing permissions apply.",
  status: Capability["status"] = "shipped",
): Capability => ({
  id,
  label,
  purpose,
  access,
  prerequisite,
  agentAccess,
  limitations,
  confirmation,
  status,
});
export const APPLICATION_CAPABILITIES: readonly Capability[] = [
  feature(
    "mcp-servers",
    "MCP Servers",
    "Switch between the User and Project configuration tabs. Use Add server to open the guided form or Edit JSON to edit raw mcp.json in a modal with Save and Reset controls. Use each server row's Actions menu to edit, move, manage credentials or OAuth sign-in, enable or disable, test connection, or remove the server. Connections shows project approval and active session disconnect/reconnect controls. The MCP Servers actions menu groups reload, backup restoration, reset, interrupted transaction recovery, cleanup verification and the safe troubleshooting report.",
    "Settings → MCP Servers",
    "none",
    "human-only",
    "User configuration is database-independent. Project configuration requires a known project (loaded or not) and captured database identity. Project definitions shadow user IDs, including disabled/unapproved entries. New definitions are disabled. Authentication and observed connection health are separate from configured enablement and project approval. Credential references are resolved only in the backend after explicit entry. No credentials or approvals move. Playwright/Context7 templates are opt-in. Invalid files block guided saves; bounded safe malformed files can be repaired in the Edit JSON modal or reset with private preimages. Pending recovery blocks affected writes. Save preserves exact valid text; formatting is explicit and Reset reloads the latest saved file. Restore requires a reviewed valid unpinned backup and fresh revisions; absent-file backups remove the dedicated file. Reset clears this configuration, or User and this project, preserving other project files, credentials, built-ins and running work. Clearing a project may reveal User definitions; clearing User affects other projects. Enablement and approval changes affect future connections. Existing connections retain their captured revisions until explicit Disconnect or idle Reconnect. Reconnect replaces all connectors in the owning ACP session and requires provider load/resume support; otherwise start a new session. Tests initialize/discover only, require project approval, and confirm stdio command launch. Unavailable connectors warn while other tools remain usable. Credentials use macOS Keychain, Linux Secret Service or Windows Credential Manager through a bounded helper. Locked/unavailable storage never falls back silently. Explicit temporary storage lasts until backend restart or sign-out. Security-relevant definition changes require new credential review; label/enablement changes do not. OAuth requires issuer/scope/registration review, S256 and a page/revision-bound single-use callback. Supply client information or use advertised per-installation registration; no shared Code60 client or hosted authentication is provided. Sign-out revokes affected connections immediately; uncertain removal remains visible. Tool calls are never replayed after authentication failure; uncertain refresh requires reauthorization. Configuration recovery reviews every affected known scope and exact recorded state before Complete/Roll back. Forgotten/replaced projects, newer edits or corrupt evidence block recovery; no force or lock deletion. Verify cleanup retries only retained revoked resources, without reconnecting. Troubleshooting reports are opt-in counts/fixed codes only, with no definitions, identifiers, paths, endpoints, references or secrets. Definitions and references are excluded from awareness and agent tools.",
    "Review forms and Edit JSON changes before Save or Reset. Confirm removal, moves, backup restoration and reset after scope/inheritance review. Review exact project configuration before approval; confirm stdio tests and reviewed Disconnect/Reconnect effects. Explicitly choose persistent or temporary storage; review issuer, scopes, resource and registration before sign-in; confirm forgetting credentials or sign-out. Review captured revisions and effects before confirming Complete/Roll back; confirm owned cleanup verification. Review the safe report before copying.",
  ),
  feature(
    "page-navigation",
    "Page navigation",
    "Open pages and switch between the Chats and Campaigns histories through the activity bar icons, the left sidebar, the Settings list or Back and Forward.",
    "Activity bar → Relay (Ask, Mod+K), Chats, Campaigns, Projects, Search, Workspace and Settings icons; left Primary Sidebar (the chosen view; Hide sidebar / Show sidebar beside Back / Forward); Settings list (Home before a database is connected); workspace header → Back / Forward",
    "none",
    "human-only",
    "There is no navigation column. Chats is the start page once a database is connected. The left Primary Sidebar shows the one view its activity bar icon chose: Relay's chat, Chats (search, New chat, Relay, Custom Assistants and projects), Campaigns (search, Create Campaign, an accordion per campaign), Projects, Search or Settings. It is beside every page except Mission Control, which has its own until a view is chosen there and again once another page opens; it is open by default, including after an upgrade, and only Hide sidebar beside Back and Forward (or its shortcut) closes it. The browser remembers the choice. Below 42rem it lies over the page. Settings lists in the sidebar its sections and the retired System page's pages (Codebase Index, Data Viewer, Debugger, Health Check, Maintenance, Memory, Schedules, Services, Usage); the old System link opens Settings. Skip to main content moves focus past the header. Conversations keep their own actions in Chat History. Ask (Mod+K, Relay), Chats, Campaigns, Projects, Search, Workspace and Settings are in the activity bar, and Commands (Mod+Shift+P) and Alerts are in the header. Returning browsers restore a validated view of the active database, with Chats as the fallback. Restoring a view never sends a request or grants approval.",
    "No confirmation; navigation only.",
  ),
  feature(
    "navigation-history",
    "Back and Forward",
    "Return to visited pages, Settings sections, provider home, and specific chats.",
    "Workspace header → Back / Forward",
    "none",
    "human-only",
    "Renderer-memory history holds up to 100 destinations and resets on reload or relaunch. Unavailable destinations are skipped. Buttons are disabled without an available destination or while a selection is pending. Restoring a chat preserves drafts and running work; it never sends a request to an agent.",
    "No confirmation; navigation only.",
  ),
  feature(
    "memory-recall",
    "Memory Recall",
    "Inspect memories recorded as used by the displayed chat in a collapsed list of dispatched turns, each showing its memory count; select a memory to open its full details.",
    "Relay, project or worker chat → Chat Sidecar → New Tab or + menu → Memory Recall",
    "none",
    "human-only",
    "Database-independent in Relay and its workers. At most one Memory Recall tab per chat. Reads only recorded IDs while visible; current saved records, not historical snapshots. Unavailable records and malformed recall notes are labelled. Editing and forgetting remain in Memories. Awareness exposes view metadata only, never memory contents.",
    "Read-only; no retrieval or provider dispatch.",
  ),
  feature(
    "terminal",
    "Terminal",
    "Open one or more interactive shells as tabs in the chat's Sidecar, rooted in the selected agent's worktree or workspace directory.",
    "Relay, project or worker chat → Chat Sidecar → New Tab or + menu → Terminal (or Command Palette → Open terminal)",
    "none",
    "human-only",
    "Up to 16 concurrent PTY sessions; multiple terminal tabs may be opened per chat. Each is pinned to the opaque target it was opened for (worker worktree, open project root, or Relay/custom assistant workspace) and keeps its shell and scrollback alive across tab, chat and page switches until its tab closes. Closing its project, discarding its worktree, or shutting down the backend terminates owned sessions. Awareness exposes view metadata only, never terminal I/O.",
    "Human-only; agents cannot open, read, or write interactive terminals.",
  ),
  feature(
    "relay",
    "Relay",
    "Application-wide orchestration across explicit targets. The embedded Carbon prompt line opens the selected Code60 thread. Enter sends and Shift+Enter adds a line; during a turn Enter queues and Cmd/Ctrl+Enter sends now. Stop targets the current turn and holds the queue. It survives restarts: scrolling up loads earlier saved messages above the live ones. Relay is the one assistant: it has every Code60 tool a project chat has, naming a known project's folder for GitHub and table tools. It lists the campaigns of every project and messages their Work Owners, but cannot create or archive a campaign or change its limits. Open in Chats turns its sidebar view into a tab. On a project page, each message carries that project as a tag above the message field that you can remove.",
    "Activity bar → Relay (Mod+K), or Sidebar → Chats",
    "provider",
    "existing-tools",
    "Requires explicit target and direct/worktree mode; selection and history grant no authority. Every automatic message (worker results, schedule runs, briefs, Work Owner messages, feedback) reaches it through its mailbox, after the person's queued messages. Scroll-back reads 50 saved messages per page and shows at most the latest 500; older messages stay on disk.",
  ),
  feature(
    "custom-agents",
    "Custom Assistants",
    "Create personas: application-wide assistants with special instructions, Relay's tools and one persistent conversation each. One can also belong to a campaign.",
    "Sidebar → Chats → Custom Assistants → New Assistant; assistant row or chat → Actions → Edit, Pause or Resume, Archive, Delete; Settings → Archive → row → Restore; Relay and Work Owner agents → code60_list_assistants and code60_change_assistant",
    "none",
    "existing-tools",
    "Up to 64 assistants, 120-character names and 32,000-character instructions. Each has a provider (default the primary) and model (default the provider's). Independent histories, workspaces, workers and memory scope; no automatic task resumption. Stop it before editing; edits apply on next human Send, preserving history. Paused: no messages or schedules. Agents change assistants only when the person asks: Relay any, a Work Owner only its campaign's; workers, campaign assistants, other Custom Assistants and project chats have no such tools. Refused: a name clash in the same scope, a busy one's edit, a change to the calling chat.",
    "Menu archive, pause, resume and delete ask in the page first; delete stops a busy one, then removes its history, schedules and worktrees. An agent change waits for the person's approval on a card in its chat (edit shows old beside new; delete is a danger card, Cancel by default), warning of a schedule under 30 minutes or 6+ campaign assistants.",
  ),
  feature(
    "projects",
    "Projects",
    "Retain independent project workspaces and conversations. New Session starts a project-bound chat.",
    "Chat History → Select Project, Chat History → New chat (Select Project, New Session, Stop project work, Forget), Home → Projects, Commands → Open project, or Commands → Open project: a stored project",
    "database",
    "read",
    "Opening a project is a human action; opening never initializes Git. Manually opening a project with no existing chats starts its first project session (startup restore does not auto-start chats). Archiving the last displayed project chat returns to Relay without creating a replacement. New Session explicitly creates an additional chat. Project chat auto-names are limited to 19 characters. Manual names and existing titles are unchanged. Stop project work stops project work and Relay workers in that folder, pauses replacement for that task/target and keeps the project open. Other folders continue. Forget stops the project's project-owned work, closes its terminals and removes the project from Code60; its folder, saved chats and runs are kept, and adding its folder again brings it back. Every control that opens or chooses a project opens the Projects dialog, latest first: search, select, add a folder with New Project, or forget. Stored projects appear in Commands as Open project and Forget project, with Forget all projects behind a confirmation. Relay, Custom Assistant chats, project chats, and workers are listed in Carbon's Chat History panel, the left sidebar, alongside a Projects header with Select Project.",
    "Open database… and New database… open the host chooser directly, at the default Code60 databases directory when contained in configured roots. The authenticated host folder chooser is a standard Carbon tree view. It opens at the remembered parent folder of the last opened project (or the sole healthy workspace root) with that location expanded; workspace roots are its top-level entries, folders load when opened, and a long folder offers Show more. Select a folder and choose it (or select a database file to open it), and use New folder to create a folder inside the selected one; dotfolders are hidden for folder selection. Codebase Index's repository chooser uses the same tree but chooses only Git repository roots; any other folder shows Not a Git repository. Directory symlinks within configured roots traverse safely with TOCTOU checks; out-of-root symlinks and unavailable roots appear disabled with the reason as a tooltip. Code60 internal state/data directories and .git folders are hard-blocked; choosing $HOME, /, or sensitive credential/system folders asks for explicit confirmation before opening. OS EPERM/EACCES errors surface the actionable macOS Privacy & Security or POSIX guidance. Opening a closed project from Search shows a confirmation with the exact path, Git worktree readiness, non-sandbox execution notice, .mcp.json presence, and an option to turn off auto-approve before opening. Stop project work requires the Stop project work confirmation; cancelling leaves work running. Forget asks for its own Forget project confirmation naming the folder; cancelling keeps the project open and listed.",
  ),
  feature(
    "project-pages",
    "Projects page",
    "Read one project's open and merged pull requests with their checks, its open issues, and its chats.",
    "Activity Bar → Projects → a project → Pull requests, Issues or Chats",
    "database",
    "human-only",
    "Each project in the Projects view opens its own tab; links show the last chosen, else the first. Pull requests lists open pull requests, then merged ones newest first. Issues lists open issues. Each title links to GitHub, and both are read only while shown. Chats lists the chats of open projects, and a row opens its chat; one not open offers Open. It changes nothing on GitHub.",
  ),
  feature(
    "workers",
    "Workers",
    "Delegate and follow up with owned coding agents; replies typed during a turn queue or send now.",
    "Chat, existing worker tools, and Settings → Data Viewer → Sessions",
    "capacity",
    "existing-tools",
    "Sessions lists every loaded project's workers and Relay's, with a project filter; New agent session asks for its project. Project workers require Git isolation with an initial commit; project chats set up Git with code60_setup_git. Idle workers keep their owner's slot. Every owner may dispatch a worktree worker with exploratory: its changes go to its own review and are never integrated automatically, and it never holds back other workers. Exploratory is refused in direct mode, and a project chat cannot mix exploratory and merged workers in one review. A worker silent for 10 minutes mid-turn, or with a permission request unanswered for 5, is reported once per turn to its owner. Results and reports go to the owner's mailbox at its next free turn.",
  ),
  feature(
    "browser",
    "Browser automation",
    "Use Headless, Visible or Existing Browser by stating a preference in chat.",
    "Relay, Custom Assistant or project chat → ask for browser automation; code60_browser",
    "provider",
    "existing-tools",
    "Default Headless. Each live conversation owns its mode and browser connection; no saved setting. status/set-mode never launch processes. list-tools/call lazily run pinned Playwright MCP through Node.js/npm; Chrome must be installed. Existing Browser requires the Playwright Chrome extension and connection approval. Switching modes closes the old connection and loses isolated state; errors never fall back. Calls are serialized, bounded to 100 seconds, and cancellation/Stop/Undo/provider replacement/shutdown close owned processes. External website changes are not undone by message Undo. Browser tools are unavailable to workers, setup probes, helpers and the scheduler. User-configured MCP servers stay independent. Only product-allowed browser tools; no host-code, install, upload or WebMCP tools. Private npm context; 32 MiB temporary automatic artifacts, explicit outputs directly in the owning conversation workspace. Only dispatched turns have browser authority. No native desktop control.",
    "Existing Browser uses the extension's connection approval; Code60 does not bypass it or provide an extension token.",
  ),
  feature(
    "reviews",
    "Reviews",
    "Inspect pinned revisions and captured worker changes through quiet change links; add exact saved code references to the existing composer.",
    "Chat → files changed → read-only diff → select code → Add to chat; Changes → older snapshots",
    "runtime",
    "existing-tools",
    "At most eight removable references per message. Corrections use normal chat. Historical evidence does not restore worker ownership; partial changes do not imply success.",
  ),
  feature(
    "chat-attachments",
    "Chat file attachments",
    "Attach text files, PNG or JPEG images to project chats, Relay and assistants. Paste screenshots into the composer or choose files.",
    "Chat composer → bottom left → Attach files (paperclip)",
    "runtime",
    "human-only",
    "Up to eight files, images and saved code references combined. UTF-8 text files are limited to 8,000 characters and delivered as quoted, untrusted content. PNG and JPEG input is limited to 24 MiB and 32 megapixels. The composer labels images resized to fit 480 KiB each. Images total at most 672 KiB per message and require an image-capable provider and model. Send images alone or with text. History shows names only. Local paths stay private. Undo and queue editing restore the attachments.",
  ),
  feature(
    "shown-images",
    "Images in agent replies",
    "An agent shows an image, such as a screenshot, inline in its chat turn. Click it to enlarge.",
    "Any chat or worker agent → ACP image block, or code60_show_image (path, caption)",
    "runtime",
    "existing-tools",
    "Only files in the agent's working folder, symlinks resolved; no '..', URLs or data URLs. PNG, JPEG, GIF or WebP by signature, up to 5 MiB; shown at most 2560 px, 1 MiB. 8 per turn. Kept privately by hash across restarts; never in titles, memory, briefs, reviews, telemetry or exports. Caption is plain text.",
  ),
  feature(
    "apply-undo",
    "Checkpoints and message Undo",
    "Automatically checkpoint requests and merge each settled worker turn straight into the project folder; Undo restores covered files and rewinds conversation context without resending. Merges from concurrent chats take turns and are three-way, so none overwrites another; a conflict writes nothing and goes back to the orchestrator. A changes tag above the composer opens the Changes tab.",
    "Chat → latest user message → Undo; project chat → changes tag above the composer → Chat Sidecar Changes tab",
    "runtime",
    "human-only",
    "Zero-edit requests can rewind. The request, saved-code references and attached files return unsent. Direct-folder snapshots also rewind manual edits since their checkpoint; Git metadata and Code60 state are excluded. Direct preimages and current Undo reads allow 32 MiB total regular-file contents, 10,000 entries per folder and 64 directory levels; links are unsupported. Nested children share parent coverage; adding a parent after child execution needs a new request. Checkpoints have bounded 256 MiB storage; Undo keeps the newest 100 prior requests. Interrupted Undo requires explicit recovery, even without a live provider. No automatic commit or reversal of external effects. A merge is all or nothing per worker turn. A JSON file whose line merge fails merges by key, and array entries by id or path, when both sides are written as JSON.stringify writes them. A chat working tree saved by an earlier build lands in the project once when the chat loads; a conflict keeps its branch. Relay integrates into its target automatically.",
    "Browser confirmation names request and targets, warns about replacing an unsent draft and direct-folder manual edits. Isolated conflicts block rather than overwrite newer edits.",
  ),
  feature(
    "files",
    "Files",
    "Browse files and bounded read-only previews in the resizable Chat Sidecar beside the active chat or worker session. A tab strip over the Main Tab Area lists the chats and pages open in the window, while the Chat Sidecar on the right has its own tab strip for chat-associated tabs: File Explorer (at most one), associated opened files (multiple), Terminal (multiple), Changes (at most one) and Memory Recall (at most one). The Chat Sidecar is toggled open by default via the panel icon in the upper-right app header and hides when no chat is active. Before any Sidecar tab is opened, the Sidecar shows a New Tab page offering File Explorer, Terminal, Changes or Memory Recall; once at least one tab is open, the Sidecar's + button opens a dropdown menu, focusing an already-open single-instance tab without side effects, and closing the last open Sidecar tab closes the Sidecar panel. Choosing a chat or page opens it in its own tab (or focuses its tab if already open), and every opened tab stays open until closed. Select a tree row with one click. Press Enter to open a file's preview tab. In a project chat a double-click opens the file in its default app (see Open with); in Relay and Custom Assistant chats it opens the preview tab. Enter or a double-click toggles a folder, and so does the chevron.",
    "Chat → Chat Sidecar → New Tab or + menu → File Explorer, Terminal, Changes or Memory Recall (toggle via upper-right header panel icon)",
    "runtime",
    "read",
    "Sidecar tabs, order and selection are independent per session, retained during navigation until project close or renderer reload. Chat and page tabs belong to the window and are not kept across a reload. Chat and its Sidecar sit side by side across a resizable dividing line. Tabs that are not on show release file subscriptions and terminal reads. Archived reviews remain read-only in a reachable file tab. Arrow keys move between tabs; Enter/Space chooses a tab. Delete closes the focused tab, and dragging a tab or Alt+Left/Right reorders it. Every tab can be closed. Closing the last Sidecar tab closes the Sidecar; closing the last chat or page tab shows a Code60 default page. Awareness can read only authorized open cached previews from the exact active file subscription, not arbitrary paths.",
  ),
  feature(
    "open-with",
    "Open and Open with",
    "Open a file or folder from a project chat's File Explorer or a campaign's Workspace tab in an installed program. Right-click a row for Open (its default app) and Open with, which lists the apps the system says can open it, its default first and marked, and ends with Other… to choose any installed app. Ctrl or Command click selects several rows; a right-click on one of them applies to all, and Open with then lists only the apps every item shares. Double-click a file to open it in its default app.",
    "Chat → Chat Sidecar → File Explorer → right-click a row; campaign → Workspace tab → right-click a row",
    "runtime",
    "human-only",
    "Only project chats' File Explorers and campaign Workspace tabs have Open and Open with: Relay and Custom Assistant chats have no row menu, and a double-click there still opens the read-only preview. Open with is offered on macOS (LaunchServices) and Windows (the shell's file associations); Linux has Open only. Other… on Windows shows the system's Open With dialog for each file and is left out when the selection holds a folder. Symbolic links and other trees, such as the folder and database choosers, have no menu. Picked apps are not remembered and default apps are never changed. A failure leaves the tree as it is: nothing is retried or opened in another app. Each item is checked again just before it opens, which narrows but cannot close the race in which it is swapped for a link in between. Items that run as programs: on Windows .exe, .com, .bat, .cmd, .ps1, .msi, .vbs, .js and other program, script, installer and shortcut types; on macOS .app, .command, .sh, .tool, .pkg and other bundle and script types, and any file with an execute bit; on Linux .desktop, .AppImage, .sh and executable files (the full lists are in src/platform/open-with.ts); the lists are best effort. The question guards against mistakes and is not a security boundary: the page's confirmation is trusted, and a page that holds a session can already use the Terminal and agents.",
    "Each item must be inside the tree's root (the chat's project folder or worktree, or the campaign's folder), checked without following links, and an app must be one the system lists for every item or one the person picked in the system's chooser. Opening an item that runs as a program (an application, installer or script, judged by the backend from its type and, on macOS and Linux, its execute bits) in its default app, or in itself, first asks in a dialog naming it, with Cancel as the default; nothing opens until Run. So does an app picked in Other… that lies inside the tree's root, and Run then opens the picked app without showing the chooser again. Each failure, a moved or deleted item or an app that could not open it, has its own error toast.",
  ),
  feature(
    "html-preview",
    "HTML preview",
    "Show an HTML file from a project chat's File Explorer or a campaign's Workspace as a page in its Chat Sidecar tab, with its styles, scripts and images. Preview / Source switches to its text.",
    "Chat → Chat Sidecar → File Explorer or Workspace → select an .html or .htm file → Enter, or right-click → Preview",
    "runtime",
    "human-only",
    "Only on the computer Code60 runs on: over LAN, and in Relay and Custom Assistant chats, the tab shows source. The page loads again when its own file changes; Reload fetches changed styles or scripts. A link to another site does not load in the tab; Open in browser shows the page in the system browser. A preview's address works until the backend stops or 64 newer ones replace it.",
    "The page runs in a frame on an origin of its own (<id>.localhost), read-only and without Code60's credentials. It can read files of its tree except links and names that start with a dot, and its scripts can reach the internet.",
  ),
  feature(
    "commands",
    "Commands",
    `Use bundled or saved reusable prompts with a leading $name. Bundled commands: ${BUILTIN_COMMANDS.map((command) => `$${command.name}: ${command.description}`).join(" ")}`,
    "Settings → Commands; project composer / or $ command picker",
    "database",
    "existing-tools",
    "Choose a slash suggestion to insert its $name token, then add arguments. An unselected /name is plain text. Saved names override bundled names. Commands expand only in project orchestrator chats, not Relay or worker chats. Conversation commands do not grant new execution authority. Relay has no command creation tool; reading never executes.",
  ),
  feature(
    "prompts",
    "System Prompts",
    "Inspect all 41 internal prompts by canonical dotted ID and customize the 10 editable project, handoff, and utility templates.",
    "Settings → System Prompts → filter by ID/name and Save, Discard changes, or Reset to default",
    "database",
    "read",
    "Database overrides precede config and built-ins for the 10 editable templates. Safety wrappers, strict JSON schemas, built-in commands, and Relay/Custom Assistant prompts are read-only; Relay stays independent of project databases.",
  ),
  feature(
    "global-rules",
    "Global rules",
    "Write natural-language rules that Code60 sends to every agent, in every project.",
    "Settings → Rules",
    "none",
    "human-only",
    "One application-wide text of at most 8,000 characters. Sent at the start of each turn to Relay, Custom Assistants, project chats and their workers, and Scheduled Jobs. A change applies from the next turn of live and future sessions. The rules do not show in transcripts. The headless CLI and one-turn helpers such as chat titles do not receive the rules.",
  ),
  feature(
    "campaign-rules",
    "Campaign rules",
    "Write rules that Code60 sends to the agents of one campaign only, and approve or decline the rules its agents propose.",
    "Campaign Home → Rules (Add, Edit, Delete, History); the proposing agent's chat → approval card → Approve, Edit or Decline; Work Owner and campaign assistant agents → code60_campaign_rules and code60_propose_campaign_rule",
    "database",
    "existing-tools",
    "An ordered list of up to 50 rules, each 1 to 1,000 characters, 8,000 in all. Sent after the global rules at the start of each turn of the campaign's Work Owner, its assistants and their subagents, and at the start of each independent review of its changes; never to Relay, other chats, Scheduled Jobs, the headless CLI or one-turn helpers. Global rules win over campaign rules, and campaign rules over campaign.md. A change applies from the next turn. Rules do not show in transcripts. At most 10 proposals wait per campaign; a proposal whose rule changed first is out of date and can only be declined. Message Undo does not revert a rule. Archive keeps the rules; delete removes them and their history.",
    "The person's own saves on the Rules card need no card. An agent's proposal changes nothing until the person approves its card, which shows a new rule's exact text, or a diff for an update or delete, with an optional note; the agent is told the outcome, the final text and the note.",
  ),
  feature(
    "campaign-side-chats",
    "Campaign side chats",
    "Talk with an agent of one campaign about ad hoc work of the person's own, with the campaign's context and tools but no standing job, special instructions or schedule.",
    "Campaigns sidebar → a campaign → Side Chats + (New Side Chat) makes one at once and shows its chat; its row opens it; the side chat's header → Rename, Archive or Delete; Campaign Home → Agents lists it; Relay or the campaign's Work Owner → code60_change_assistant with create_side_chat → card in its chat → Create; Settings → Archive (kind Side chat) restores or deletes one",
    "git",
    "existing-tools",
    "A side chat is a record of the assistants' catalog (agents.json format 6, written only while one exists) and counts toward its 64 entries with assistants, archived ones included; it never becomes an assistant. It is named by a new adjective-animal handle that no chat, subagent or other side chat holds, until the agent reports a title or one fallback title run after its first exchange titles it; a title the person sets is never replaced. Each turn gets the Operating Contract, the global and campaign rules and the built-in side chat rules; the campaign's ASSISTANT-RULES.md is not used. It has an assistant's campaign tools without the schedule tools, cannot be edited, paused or resumed, and names a task for each subagent. It messages only its own Work Owner (side:<id>), which is told each turn of its open side chats; a message to or from an archived, deleted or other campaign's side chat is refused. Agents ask for one only when the person asks, giving only the campaign; a Work Owner only for its own. Agents cannot list, rename, archive or delete one.",
    "The person's + makes one with no form and no confirmation. An agent's request creates nothing until the person presses Create on its card; Cancel is final for that request. Archive and delete ask first in the page, as for an assistant.",
  ),
  feature(
    "archive",
    "Archive",
    "Restore or delete archived chats, campaigns and Custom Assistants.",
    "Settings → Archive",
    "none",
    "human-only",
    "Newest first, all projects; filter by project and search by name. Items of an archived campaign restore only with it; a missing project folder blocks restore. Delete is confirmed, cannot be undone, removes local records, files, worktrees and code60/ branches, and never touches GitHub. The only place that restores or deletes.",
  ),
  feature(
    "message-envelopes",
    "What was sent to an agent",
    "See who sent each prompt, the parts Code60 built it from, and the exact text the agent received.",
    "A chat, Relay or a worker's conversation → Sent by, under a prompt",
    "none",
    "read",
    "Only for prompts recorded since this was added. The text is kept with the run's records. Helper turns record the same envelope. Code60 tool calls are recorded by name, input digest and outcome.",
  ),
  feature(
    "orchestration-permissions",
    "Code60 auto-approval",
    "Choose whether to review each permission request from Relay, Custom Assistants, project chats and their workers, and separately agents' GitHub changes.",
    "Settings → Auto-Approve",
    "none",
    "human-only",
    "Defaults on. Changes apply to new ACP requests in live and future sessions. Pending requests still need an answer. Manual runs and scheduled automations have separate policies. A GitHub switch defaults off; the trust prompt's opt-out sets both off.",
    "When off, choose Allow once, Allow for this session (exact repeats only) or Deny in the requesting conversation. The Workspace approval count opens a waiting conversation, including archived project chats with a pending request.",
  ),
  feature(
    "web-server",
    "Remote Access (Beta)",
    "Enable paired access to Code60 from another device on the same trusted LAN.",
    "Settings → Remote Access (Beta)",
    "none",
    "human-only",
    "Off by default; remembers the enabled preference. Uses the current primary private IPv4 address and existing application port. Only the controlling localhost browser can toggle access or create single-use 60-second pairing codes; LAN always requires pairing, with ten attempts per minute. Paired devices use the full app with explicit single-browser control takeover, which moves waiting confirmations to the new window. Pairing with a code remembers the device at that LAN URL (only its credential's hash is saved), so new tabs, a backend restart and toggling access need no new code. Code60 reuses its last port when free; a taken port or a new address is a new URL that needs a new code. The localhost page lists paired devices with Forget and Forget all; forgetting ends the device's tabs at once, and devices unused for 30 days are forgotten. Disabling, address changes and backend restart end LAN tab sessions; approved work continues. HTTP is not encrypted. Native execution and the dev-container start launcher are supported; ordinary containers without the host controller report unavailable. LAN serves bundled assets without Vite/HMR or source maps. No custom ports, TLS, public hosting, router/firewall changes, passwords or separate service. Codes and device credentials are private responses, never URLs, cookies, snapshots or diagnostics.",
    "Turning the switch on explicitly enables trusted-LAN access. Pair each remote browser using six digits displayed as 123-456 (the hyphen is optional when entering it); take control explicitly. Server administration is localhost-only. Before provider setup, close the setup dialog and choose Remote Access (Beta) on the start screen.",
  ),
  feature(
    "container-preview",
    "Container Preview",
    "Open a web server that an agent or you started inside the Code60 Docker container, such as a development server, in its own browser tab.",
    "Settings → Container Preview",
    "none",
    "human-only",
    "Docker container on a loopback origin only; otherwise the page reports it is not available. Lists TCP ports 1024 and above that listen on container loopback (IPv4 or IPv6), excluding Code60's own sockets. Only the controlling browser can list ports, and previews are never served over the LAN. Each preview has its own address (http://<port>.localhost:<Code60 port>/) so the previewed page cannot reach Code60. Like a development server on localhost, a preview needs no sign-in: any page open in a browser on this computer can reach it, so do not rely on it being private. It works while the server runs, can be bookmarked or typed directly, and stops when the server stops. HTTP and WebSocket traffic (hot reload) are supported. Agents cannot list or open previews.",
    "Click the address beside a listening port to open it in a new tab, or bookmark it. Only open servers that you or your agents started.",
  ),
  feature(
    "token-vision",
    "TokenVision",
    "Show AI-generated text (assistant messages, thoughts and memories) in the Oxanium font, in a color you choose for light and dark mode.",
    "Settings → TokenVision",
    "none",
    "human-only",
    "Off by default. Local to this browser or app window and saved there; nothing is sent to the backend. Oxanium is bundled with the app. With no color chosen for a color scheme, the text uses a shade of the current theme color. Changes only how text is displayed; agents cannot read or change it.",
    "Turn on the switch, then pick a color for light mode and one for dark mode. Reset returns a mode to the theme-color shade.",
  ),
  feature(
    "mission-control",
    "Mission Control",
    "Inspect live telemetry (estimated token spend, CPU, disk, running and working agents, open Debugger cases, ACP/turn event counts) in a VS Code-style workbench of tabbed panel groups: Trends, Events, Terminal, Heartbeat, Snapshot JSON and Event log, which can be resized, split, re-docked by dragging tabs, added, closed and maximized, with a Chat History sidebar opening chats in a docked drawer.",
    "Settings → Mission Control",
    "none",
    "read",
    "Database- and provider-independent. Samples host CPU utilization, disk space used, running/working agent counts, open Debugger cases, and per-interval ACP/turn event spikes (tool calls, thoughts, ACP payloads, turns started, turns ended) every second into a bounded 24-hour in-memory backend ring buffer plus a 200-record newest-first live event stream; cumulative estimated token spend is hydrated from local UsageStore history across selectable 30s, 1m, 2m, 5m, 15m, 1h, and 24h windows with honest pre-startup gaps; each Trends panel has its own window, metrics and curve/smoothing settings, and each window in use is fetched once. The layout persists in browser storage with Default, Monitoring and Terminal focus presets and Reset; every drag action has a keyboard path (group menu, Alt+Left/Right, Delete, focusable sashes). Terminal and Heartbeat are single-instance. Includes a collapsible left Chat History sidebar opening chats in a narrow drawer. Telemetry RPC is read-only; no agent or MCP access.",
    "Read-only telemetry view; chat interactions in the sidebar drawer follow standard conversation confirmation rules.",
  ),
  feature(
    "github",
    "GitHub",
    "Sign in to GitHub through the Code60 GitHub App, then read the open pull requests, open issues and CI check summaries of one known project's github.com repository at a time, and comment on, merge or close them and rerun failed checks.",
    "Settings → GitHub → Sign In with GitHub; Repository (when there are several); a row's actions menu → Comment, Merge, Rerun Failed Checks or Close; Actions → Disconnect; project chat → code60_github_pull_requests, code60_github_issues, code60_github_checks, code60_github_comment, code60_github_merge, code60_github_set_state, code60_github_rerun_failed",
    "none",
    "existing-tools",
    "Database- and provider-independent. Changes from the page: comment; merge only at the head commit shown; close; rerun the head commit's failed GitHub Actions runs. Each is sent once; an unanswered change is reported as unknown and the list is read again. Agents can make the same changes; Code60 asks in the chat first unless GitHub auto-approval is on in Settings → Auto-Approve (default off). Only a campaign pushes, creates or merges, within its limits and with the same sign-in, to the project's github.com repository; no labels or logs. Supports github.com only; each repository is a project's origin remote, read locally. It lists every known project's repository, loaded or not, and shows one at a time: the first until you pick another. While shown and not paused, the page rereads about every minute and on becoming visible, in one GitHub request; reads of a repository are shared for 15 seconds; a failed background read keeps what is shown. The browser names a project only by an opaque ID, never a path. Agent tools go to every orchestrator, never workers; Relay and Custom Assistants name a known project. Sign In with GitHub shows a code to enter on GitHub. The sign-in is verified with GitHub, then stored write-only in the OS keychain (or, with consent when no keychain is usable, in backend memory until restart, or in a Code60 container in a private file in its persistent home that survives restarts); its token is sent only to api.github.com and to a campaign's push, and never reaches agents, providers, terminals or MCP connectors. Code60 reaches only repositories with its app installed. Code60 renews the token itself; the page shows when the sign-in ends and warns a week ahead. Personal access tokens are not supported; one an earlier release stored is shown as rejected until you sign in. GitHub refuses an app's push that changes .github/workflows, so such a push fails with that reason. One read returns at most 30 open pull requests and 30 open issues; each pull request's check summary counts check runs and commit statuses. When GitHub rate-limits the token, Code60 sends nothing with it until the reset time (at most an hour); unchanged REST reads use GitHub's 304 Not Modified, which does not count. The backend also reads up to 32 known projects, open or not: each one's open pull requests, issues and 20 latest merges; a failing project leaves the rest. A failed read or refused change shows its fixed reason with GitHub's own words after it, credentials redacted and cut to 2 KiB; agent tools get the fixed reason only. Agent tools return at most 8000 characters of a body and 100 check runs, and mark GitHub text as untrusted. No GitHub Enterprise Server, multiple accounts, webhooks or background polling.",
    "Connecting and disconnecting are human-only; Disconnect asks for confirmation. Merge and Close ask in the page. An agent change asks in the chat unless GitHub auto-approval is on.",
  ),
  feature(
    "providers",
    "Providers",
    "Verify and choose coding-agent providers, starting with the built-in Code60 Agent (the default) connected by an OpenRouter API key; inspect and clear saved per-connector orchestrator and worker model defaults.",
    "Settings → Providers → a row's drag handle, Move up or Move down, or Alt+Up Arrow and Alt+Down Arrow on a row; More actions beside a provider → Sign in again, Disconnect or Set as Primary; Settings → Providers → Code60 Agent → OpenRouter API key",
    "none",
    "read",
    `Database-independent. Add Provider verifies catalog connectors. Code60 Agent is built in (no installation) and is listed first; Enter OpenRouter API key stores the key write-only in the OS keychain (or, with explicit consent when no keychain is usable, in backend memory until restart) and injects it as OPENROUTER_API_KEY only into that agent, whose default model is openrouter/anthropic/claude-haiku-5.5; the Providers page can replace or remove the key and shows only its status. A key supplied to the backend as OPENROUTER_API_KEY (the way to keep the agent ready across Docker container restarts) takes precedence: the backend removes it from its own environment at startup, keeps it only in memory, never stores it, the Providers page shows it as set in the backend environment and read-only, and changing it means recreating the container. After connection, choose Close or Add another provider. Standard Codex setup offers explicit installation of pinned @openai/codex@0.171.0 and device-code sign-in. The standard Claude and Codex commands launch exact ACP adapter releases (${pinnedAdapterCommand("claude")[2]} and ${pinnedAdapterCommand("codex")[2]}); saved unpinned commands from earlier releases are migrated. A non-root backend user is required; Codex and the Claude ACP adapter require npm. The controlling setup dialog alone receives temporary codes and official HTTPS sign-in links; authorization-code paste-back and the fixed Copilot private-file storage confirmation are ephemeral. Login requires enabled ChatGPT device-code authentication, then a fresh ACP probe and automatic save. Closing, reload, takeover or shutdown cancels setup without logout. Other standard harnesses offer fixed pinned installations and browser sign-in: Antigravity with code paste-back, Claude subscription or Anthropic Console with code paste-back, Copilot and Kiro device codes, Droid device pairing, and OpenCode ChatGPT or GitHub Copilot OAuth. Custom launch commands and enterprise endpoints use manual setup. Credentials and managed tools persist in the backend user's home, including the container home volume. No account switching, logout, API-key entry for other providers, or management MCP tools. The list is a saved order numbered from 1, and position 1 is the primary. Each move saves at once; moving a provider to position 1, or Set as Primary, makes it the primary and the others keep their order. A new provider joins at the end. If a chat, Relay, assistant, new worker or review cannot start its provider (sign-in, quota, spawn failure, slow start), it moves to the next ready one in this order and stays, with a notice; a spawn failure or slow start is retried once, and fallback starts get 60 s. If all fail: one error. Never mid-turn or for scheduled jobs. Set as Primary uses saved command verification; Disconnect removes only Code60 membership and retains model defaults, history and external login. Sign in again opens setup at a connected provider's sign-in step, for when its login expired or failed: a failed or cancelled sign-in returns to that step, and success re-verifies the provider and keeps the primary, every connection and its order. It is offered for providers Code60 signs in to (not custom launch commands or the Code60 Agent, whose key has its own row). These actions require stopped interactive agent work and no setup transaction. The primary cannot disconnect until another provider is primary, except when it is the only connected provider: disconnecting it leaves no provider, keeps its saved key, and Add Provider reconnects it through first-run setup. Verified membership is not live connection health.`,
    "Installation and login are explicit human-only setup actions. Install [provider] and sign in authorizes the fixed release installation and continuation into browser login; authorization happens on the official provider website.",
  ),
  feature(
    "code-mode",
    "Code Mode",
    "Let agents reach connector tools by writing a short script, so only its result returns to the model; turn it off per provider.",
    "Settings → Providers → Code Mode beside a provider",
    "provider",
    "human-only",
    "On by default for each provider marked On in COMPATIBILITY.md; other providers keep direct connector tools and show no switch. Chats and workers only, never scheduled jobs. A change applies to sessions that start after it. Scripts run in a sandbox with no network, files or environment and reach only the tools their session already held. Code60's own state-changing tools stay direct.",
    "Approving a script approves every tool call in it. Only a person can change the switch.",
  ),
  feature(
    "model-settings",
    "Model and reasoning",
    "Switch model and reasoning between turns in a chat, and save confirmed role defaults for new sessions.",
    "Chat or worker composer → Model. Settings → Providers → Clear beside a saved model default",
    "provider",
    "human-only",
    "Only settings advertised by the provider are available. Each build keeps its settings through repairs. If a choice is unavailable, the build waits. Chat changes require an idle connected session. Busy: Available after this turn; ended: Last reported; timeout: Model unconfirmed. Defaults apply only to new sessions, model first; unavailable values produce notes, never substitutes. Orchestrator covers Relay, project chats and Custom Assistants. Workers do not follow parent changes. No changes to helpers, automation or resumed sessions.",
    "Human selection only; no model-switching MCP tool. Main derives saved values from the owned session.",
  ),
  feature(
    "memory",
    "Memory",
    "Learn and recall scoped evidence when enabled, automatically and through explicit agent tools.",
    "Settings → Memory; Settings → Data Viewer → Memories",
    "none",
    "existing-tools",
    "Memory Off disables learning/recall and every memory write tool, not session-local continuity. No memory records exposed through awareness. Relay, Custom Assistants and project chats may search, list, read, record, correct, promote and forget memories; workers receive no memory tools. Scope is derived from the calling conversation, never from tool arguments: an agent reaches its own conversation, its project and global records only. An agent cannot forget a pinned record, cannot pin or unpin one, and cannot change Memory On/Off, retention, reindexing or whole-scope forgetting. Agent writes are recorded as agent-reported and credential-scrubbed, and an explicit memory is excluded from automatic extraction.",
    "Promotion to global and forgetting ask the person through the confirmation port; a pinned record is refused before anyone is asked. Recording and correcting need no confirmation and stay visible as agent-reported in Settings → Memory.",
  ),
  feature(
    "continuity",
    "Context handoff",
    "Maintain bounded session continuity between turns and switch connected providers mid-chat from the composer provider logo in Relay, Custom Assistants, and project chats.",
    "Chat composer → provider logo dropdown; automatic between-turn application lifecycle",
    "provider",
    "read",
    "Mid-chat provider switching requires at least two connected providers and an idle, restored, or ended turn (disabled during an active turn); worker chats stay single-provider. Code60 starts and verifies the target provider before retiring the prior session, applies saved orchestrator model defaults, transfers running worker ownership, records an inline persisted handoff notice in the transcript, and injects a bounded deterministic summary on the next turn without changing the global primary provider. Automatic handoffs never restore permissions or replay dispatched work; independent of Memory On/Off.",
  ),
  feature(
    "automations",
    "Background Jobs",
    "Background jobs run recurring single-prompt jobs on their own, outside any conversation. A person can no longer create or edit one; jobs saved earlier keep running, and Settings → Schedules lists them with Run Now, Pause, Resume and End.",
    "Settings → Schedules → Background Jobs; the old Scheduled Jobs link and command open Schedules.",
    "none",
    "human-only",
    "Jobs keep their schedule and run in the backend, one at a time, with deny-by-default prompt tools. Saved workflow jobs were removed with workflows; the Inbox names them once. Closing the browser leaves scheduled work running; stopping the backend stops it.",
    "End asks for confirmation: Cancel active work first. Saved run evidence and worktrees are kept.",
  ),
  feature(
    "schedules",
    "Schedules",
    "One system for everything timed a conversation asks for: Relay, a Custom Assistant or a project chat can set a one-time reminder, a recurring duty whose every run has its own done-when, or a goal it sees through over days or weeks. When a run comes due Code60 sends the conversation one message with the schedule's name and brief through the conversation's mailbox, at its next free turn.",
    "Relay, Custom Assistant and project chat agents → code60_set_schedule, code60_list_schedules, code60_report_run and code60_end_schedule; chat header → Timers → a timer’s options → Run Now, Pause, Resume or End; Settings → Schedules",
    "runtime",
    "existing-tools",
    "Every orchestrator (Relay, Custom Assistants and project chats), never workers or background jobs; a turn an incident brief started may only list them. At most 10 schedules per conversation, 3 of them with a goal, and 1,000 in all. A single run is 10 seconds to 7 days away; a repeating one runs every 1 minute to 7 days (15 minutes or more with a goal), or daily or weekly at a local time, and stops after its number of runs (at most 1,000) or when it is ended. Only Relay and Custom Assistants set goals. With only if changed, a run is skipped with no model turn while no worker turn of the conversation has ended since the last run and one is still under way; otherwise it is sent. A run that comes due again before it was sent is merged into it, never queued. A conversation can record the outcome during its scheduled turn. A project chat stops retrying an escalated update until a new run comes due. Schedules are saved with the scheduler's state and resume after a restart; a run missed while Code60 was stopped is not caught up (a missed single run is sent once), and a run that waited is sent after the restart. A Custom Assistant that is not open is opened in the background for its run. Run Now adds one run at the next free turn, even when nothing changed or the schedule is paused, and leaves its usual runs as they were; a one-time schedule then runs now instead of later. Stop or Cancel holds runs, across restarts too, until the person writes again or chooses Run Now. Undo of a request ends the schedules it set; archiving an assistant ends its schedules. The chat header shows a timer count. Timers shows the countdown, recurrence and name for each schedule. Settings → Schedules lists the next run, last outcome and skipped quiet runs; one the person pauses, resumes or ends is named in a notice before the conversation's next message.",
    "No confirmation in the chat: a run only sends the conversation a message, and its turn runs under the conversation's usual permissions. End on Settings → Schedules asks first.",
  ),
  feature(
    "campaigns",
    "Campaigns",
    "A lasting body of work in one project, led by one Work Owner agent the person talks to. It hands the work to the Orchestrator, an assistant each new campaign starts with, which splits it and starts subagents; without one it does this itself. Tasks and files are in a private folder. The person can edit a task or file, message any subagent, and approve, disagree with or ask for changes to a file the Work Owner shows. It or an assistant can have a branch reviewed independently, push it, open and update its pull request, and merge it. The person sets how far agents go without asking and their hours of work per day. When the person returns after four hours or more and something changed, the Work Owner writes a short brief at the top of the campaign. A file in the inbox folder, and a comment, review, failed or passed checks, merge or close on one of its pull requests, start the Work Owner's next turn; an assistant gets those of a pull request it opened. A task can have one owner (the Work Owner, an assistant or a subagent) that claims and releases it, shown to the person; the Work Owner can reassign it. A person can add more assistants to a campaign. Each has a name, instructions, its own lasting chat and, if wanted, a goal it checks on by itself, at once when added unless the person clears that; it reports to the Work Owner, or does the work when its instructions say so.",
    "Activity bar → Campaigns → Create Campaign; each campaign is an accordion in the sidebar, folded by its chevron: its Work Owner's subagents, Assistants (Orchestrator first; a chevron lists an agent's subagents), open Pull Requests and unfinished Tasks; the chat's Workspace tab lists its files; its name opens its Work Owner's chat and Sidecar → Campaign Home (agents, task progress, pull requests, merges per hour and day); Actions → Limits or Catch Me Up; Assistants + or Tasks + adds one; its Work Owner → code60_tasks, code60_workspace, code60_ask_person, code60_deliver, code60_review and code60_dispatch_agent with campaignTask; a file in the workspace's inbox folder; Relay → code60_list_campaigns, code60_send and code60_reply",
    "git",
    "existing-tools",
    "Only a campaign's Work Owner, assistants and side chats have these tools; the others lack code60_ask_person, name a task for each subagent, and message only the Work Owner. Relay, other Custom Assistants, workers and other chats are refused; subagents get only code60_open_campaign_home. A check-in is skipped with no model turn while the workspace, the campaign's pull requests, the project's branches and the assistant's subagents are unchanged; the first one after a start always runs. Relay can list the campaigns and message their Work Owners, and Work Owners can message Relay and each other; a message grants no authority, and Relay cannot create, archive or change the limits of a campaign. Subagents work on their own branches and Code60 never merges them into the project folder. Delivery needs the GitHub sign-in and a github.com origin, sends only code60/ branches, and can force a push of one. By default agents may merge without asking; when the person sets a lower limit, actions past it wait for them, one confirmation each. After a restart or a missing answer Code60 reads GitHub before sending again. The daily limit counts all the campaign's agent turns and reviews since local midnight; at the limit no turn starts by itself, and the person is still answered, briefs included. When nothing changed, the last brief is shown with its date; Catch Me Up always asks for a new one. Inboxes are read every 10 seconds and pull requests about once a minute; what was missed is found at the next start. Other workspace changes start no turn and are named at the Work Owner's next one. Files and comments are information and approve nothing. The prompts folder of the workspace holds what Code60 tells the Work Owner, its assistants and the independent reviewer, and how it asks for a brief and sends an update. Each starts as the built-in text, which is also used while missing or empty, and can be changed; Code60 adds back the rule that only the person approves. A file prompts/OPERATING-CONTRACT-OVERRIDE.md replaces the Operating Contract for that Work Owner. A templates folder beside a project's campaign folders gives new campaigns their starting files, and assistants from its assistants folder instead of the Orchestrator. Own Work Owner rules there also leave it out. An agent with a shell could use the person's GitHub sign-in, so only GitHub's branch protection firmly stops a merge. The workspace is beside the Code60 database, which must be outside the project. An edit based on an older version of a task or file is refused. A task's owner is the agent Code60 knows is calling, never one an argument names. A claim keeps the status and is refused while another agent owns the task; others' updates and marks are saved with a warning. The owner is cleared when the task finishes, and with a note when its agent or the campaign is archived or its subagent's run ends; a resumed one must claim again. At most 1,000 tasks of a campaign are read, with at most 100 steps each. Home counts only the campaign's pull requests GitHub says were merged in the last 24 hours, and shows a dash while a merge time is unknown.",
    "Creating, renaming and editing need no confirmation. Delivery past the limit asks first. Archive closes the Work Owner and its assistants and stops their subagents; files, tasks and branches are kept, and the campaign can be opened again.",
  ),
  feature(
    "working-state",
    "Working State",
    "Relay, a Custom Assistant or a project chat records where its work stands: the goal, the phase and why it changed, the next step, approaches it tried and rejected, and what it produced, such as a pull request or branch. Code60 saves the record and shows it to the chat at the start of every turn, so the chat keeps its place when it gets long, restarts or continues in a fresh session.",
    "Relay, Custom Assistant and project chat agents → code60_record_state",
    "project",
    "existing-tools",
    "Every orchestrator (Relay, Custom Assistants and project chats), never workers or scheduled jobs; a chat reaches only its own record. A call gives only what changed: goal (600 characters), phase (80) and why (400), next step (400), one rejected approach and why (300 each), or one artifact as a label (120) and where it is (400). Done, with a reason, clears the record. The record keeps the newest 20 tried approaches and 20 artifacts, one per label. Each turn starts with a snapshot of at most 2,400 characters that keeps the newest entries; with nothing recorded it says how to start one. The record is saved in the chat's folder as an append-only log of at most 4 MiB, kept across restarts; Undo of a request removes what was recorded since it. A record Code60 cannot read is never changed, and the chat is told it is unavailable. At 200,000 tokens of context, or half the model's window if smaller, Relay starts a fresh session on the same provider and model after its turn: the record carries over, its next request carries the recent conversation, and a note says the conversation was compacted.",
    "No confirmation: the record only changes what the chat is shown at the start of its own turns.",
  ),
  feature(
    "option-cards",
    "Option Cards",
    "An agent that needs a decision shows a card in its chat with one to five questions. The person picks one option, picks several, or writes a short text, one question per step, and sends all answers at once. You decide leaves the decision to the agent; Not now sends nothing.",
    "Relay, Custom Assistant, Work Owner and project chat agents → code60_ask_options; the card is at the end of the chat",
    "project",
    "existing-tools",
    "Never workers or scheduled jobs. A choice has 2 to 8 options, each with an optional line of detail and a recommended mark, and Code60 adds Other with a text field. Nothing is picked in advance. The agent is not paused: the answer arrives as a message Code60 sends for the person, and waits in the queue while a turn runs. The card closes when it is delivered. A chat can have 5 open cards. A card stays open across restarts and when the person writes something else, until it is answered, replaced or withdrawn by the agent. Undo of the request that asked removes the card, and Undo of the answer opens it again. Cards are kept in the chat's working state record. A file is agreed on with code60_ask_person instead, which only a Work Owner has.",
    "The person answers or leaves it; nothing is answered for them.",
  ),
  feature(
    "system-manager",
    "Services",
    "Inspect Backend Service scheduling health on the Services tab and active right-sidebar terminal sessions with their associated project on the Terminals tab.",
    "Settings → Services (Services and Terminals tabs)",
    "none",
    "human-only",
    "Services automatically checks scheduler health every two seconds (respecting global Pause polling and backing off to sixty seconds on failure), with manual refresh. The backend owns the scheduler; there is no separate service to install, start or stop. Terminals lists all live interactive shells with their project/Relay association, working directory, shell, PID, start time, and a Close control. No database is required; awareness never probes or controls services or terminals.",
    "Scheduled jobs and terminal sessions retain their own explicit controls.",
  ),
  feature(
    "health-check",
    "Health Check",
    "Inspect read-only system health across the Code60 backend, scheduler, providers, workspace stores, memory, MCP connectors, disk space and local machine context with granular per-check, category or full rechecks.",
    "Settings → Health Check",
    "none",
    "human-only",
    "No database is required. Header dots show Scheduler, Memory and Heartbeat. Passive checks run on page open; active provider authentication probes, embedding checksum verification and optional registry release checks run only on human request with per-check cancellation and never repair services or mutate state. Copy health report omits hostname, IP addresses, proxy hosts and filesystem paths by default unless opted in. Relay and awareness cannot run health probes or read host-identifying details.",
    "Read-only diagnostics; active probes run only on the user's request.",
  ),
  feature(
    "debugger",
    "Debugger",
    "The Problems table shows what each check detected, who has the case, its outcome, the next step and the repair and Relay history. Filter by status or expand a case for its fix, runbook and timeline. Diagnose everything runs passive Health Check probes. Code60 tries enabled local repairs and leaves unrepaired cases with you by default. Choose Ask Relay on an eligible case to send one report, Check again to repeat a probe, or Repair now for an available repair. Cases come from Health Check, Maintenance, failed jobs and agent runs.",
    "Settings → Debugger",
    "none",
    "existing-tools",
    "Needs no database. Stores at most 100 open and 100 resolved cases in $XDG_STATE_HOME/code60/debugger/state.json (up to 512 KiB). Each repair runs one Maintenance action (run reconciliation, stuck run recovery, Relay and sidecar recovery, low disk guard, stale temp cleanup or clean worktree removal) under the Maintenance policy, at most 3 times per case per hour with a 2 then 10 minute backoff, one at a time. With Retry failed work on (off by default), Relay may rerun a failed scheduled job, or install a connected provider whose executable is missing (only the release pinned in Code60, never a sign-in), once per failure. Automatically send Debugger reports to Relay starts off, including on upgrade. Turning it on allows up to 2 briefs per case (20 minutes each). At most 12 turns a day. A brief starts a turn only when Relay is idle, connected and not stopped. A case waits 20 minutes for an unreachable Relay or 2 hours for a busy one. Sign-ins go to a person. A turn a brief starts gets no worker, schedule or project authority, refused by Code60 itself. Only the built-in Relay has the six code60_incident tools (list, get, probe, repair, ask, close), which run only the catalog repair for a case under the same switches and budget. Diagnose everything never calls a provider.",
    "Repairs never lose work or replay uncertain work; closing a case only records that a person resolved it.",
  ),
  feature(
    "heartbeat",
    "Heartbeat",
    "Inspect recurring and manual Core Heartbeat sweeps, view all eight maintenance actions with initiation, termination and duration timestamps, initiate manual or dry-run sweeps, browse recent sweep history, and configure autonomous hygiene policies.",
    "Settings → Maintenance and local terminal → code60 heartbeat",
    "none",
    "read",
    "No database is required. Stores bounded policy and the last 50 sweeps in $XDG_STATE_HOME/code60/heartbeat/state.json (up to 512 KiB) without consuming the 5,000-entry Scheduled Jobs execution budget. Autonomously runs passive health sweeps, reconciles dead-owner runs, stops verified orphan processes, clears verified leftover-agent blocks, restarts capped stateless sidecars, applies 2 GiB/4 GiB low-disk pause/resume hysteresis, prunes stale temp/Git metadata, and removes terminal zero-diff or already-discarded code60/* worktrees past the configured age limit (one minute by default, checked every five minutes) while preserving worktrees with edits, locks, and history. Never replays uncertain work, commits, merges, or pushes. Agents can read redacted aggregate status via code60_get_heartbeat_status without paths, hostnames, IPs, raw logs, or policy/trigger authority.",
    "Manual Run heartbeat, Dry run, Cancel, and Policy changes are human-only in Settings → Maintenance or local code60 heartbeat CLI.",
  ),
  feature(
    "worker-slots",
    "Worker slots",
    "Each owner's worker slots, holders and wait reasons.",
    "code60_get_worker_slots",
    "none",
    "read",
    "Per owner, no machine-wide pool: Relay, each Custom Assistant, each project chat (maxParallel), each direct batch (parallel). Idle workers keep their slot. A full owner is refused, not queued; last refusal kept 10 min. One reason code per waiting worker. No paths or prompts.",
    "None; read-only.",
  ),
  feature(
    "usage",
    "Usage",
    "Monitor estimated token burn rates by provider, model and surface, inspect heavy chats, audit individual turns, and export JSON, CSV or Markdown reports.",
    "Settings → Usage and local terminal → code60 usage",
    "none",
    "human-only",
    "No database is required. Captures quantitative per-turn telemetry across Relay, Custom Assistants, project chats, workers, Scheduled Jobs and background helpers using a three-tier ladder (exact ACP PromptResponse.usage, derived usage_update/tool-wave estimates, and wire-text lower bounds). Local storage under $XDG_STATE_HOME/code60/usage/usage.sqlite retains up to 90 days or 500,000 turns of counts and opaque IDs only, never prompts, replies, file paths or credentials. Read-only monitoring without spend limits or guessed dollar rate tables; never exposed to agents, MCP or awareness.",
    "Choose Clear usage history to remove retained usage rows while keeping transcripts, databases and worktrees. Cancel keeps history.",
  ),
  feature(
    "data",
    "Data Viewer",
    "Inspect saved application data.",
    "Settings → Data Viewer",
    "database",
    "read",
    "Carbon tables retain saved filters, column filters and backend paging scopes. Search filters the loaded rows; retained-log searches submit to the backend. Sortable headers, single-row selection and loaded-row pagination use Carbon controls. Retained logs use backend cursor paging without a second loaded-row pager. Table settings preview density, lines, visible columns and charts; named Earlier/Later and width controls replace canvas dragging. New session actions are visible toolbar buttons. The header counts distinct Git worktrees across open projects, including main checkouts and worktrees created outside Code60. Worktrees lists the worktrees of every loaded project, with a Project column and filter; sizes are measured only while it shows. Events and Messages list every loaded project's history the same way, and Polling every loaded project's own sources. Diagnostic logs and memory records are not agent-readable.",
  ),
  feature(
    "settings",
    "Settings",
    "Choose Light, Dark or System, interface text size, signal colors, table defaults and keyboard shortcuts. Table defaults start at Low density (Carbon 64px rows), with row, column and heading lines off. Ids, paths, revisions and secondary times start hidden in the Sessions, Memories, Logs, Events and Worktrees tables until shown in a table's settings. Saved table settings retain their column order, visibility and density. Apply saves the draft, including a Reset to defaults. Cancel or Escape discards it. Browser-native window management is outside Code60.",
    "Settings → About, Appearance, Auto-Approve, Auto-Refresh, Keyboard Shortcuts, Table Defaults or Text, Workspace → Color theme; Mod+/ or ? lists every shortcut",
    "none",
    "human-only",
    "Project and conversation disclosures retain their own state. System follows the operating system. Appearance's Accent color picker changes or resets the default verdigris. This browser keeps one accent for both themes. Legacy decorative preferences remain stored. Keyboard Shortcuts rebinds, removes or resets any shortcut (Change, then press keys; a clash offers Replace) and imports or exports JSON; the keymap is saved in desktop preferences for browser and desktop app. Mod is Cmd on macOS and Ctrl elsewhere; Mod+K shows Relay in the left sidebar and Mod+Shift+P Commands, custom keys kept; pages open with G then a letter within a second; plain letters never act while typing in a field, editor or terminal; keys a browser keeps, such as Mod+N, need the desktop app; Enter, arrows and Escape cannot be rebound.",
  ),
  feature(
    "updates",
    "Updates",
    "Inspect the installed version and how to update it.",
    "Settings → Updates",
    "none",
    "human-only",
    "The backend does not update itself: no automatic checks or downloads, and no update command. Update the Docker image by pulling a newer mjholliday/code60 tag and recreating the container while keeping the code60-home volume. Desktop apps check GitHub Releases when asked, or daily if Check for updates automatically is on (off by default; downloads stay confirmed). Unsigned previews never check: install a newer package.",
    "Recreating the container stops interactive and scheduled work. Histories, databases, worktrees and settings in the volume are preserved. The browser shows the installed version and instructions only.",
  ),
  feature(
    "browser-runtime",
    "Browser access and backend",
    "Connect a browser to the local Code60 backend and manage its lifetime.",
    "Terminal → code60 status or open; Workspace → Stop Code60 Backend",
    "none",
    "human-only",
    "Distributed as a Linux x64 Docker image (mjholliday/code60) on port 6060, with unsigned Electron desktop previews for macOS arm64, Windows and Linux attached to GitHub pre-releases. Running from source needs Node >=24.22.0 <25, npm and Git on macOS Apple Silicon, Linux x64 or Windows 10 or 11 x64. The CLI has no installer, update or uninstall command, and there is no system service: the backend runs while its process, container or desktop app runs. Read-only code60 status reports the runtime and whether a backend is running; code60 open prints the address of a running backend and opens it, and never starts one. Gateway startup initializes the default database under XDG_DATA_HOME/code60/databases/default.sqlite (default ~/.local/share; on Windows %LOCALAPPDATA%\\code60) when no selection exists yet. No provider authority or agent work is seeded. Browsers connect without a code by default, with per-tab sessions and one controlling browser. Local code60 pairing on/off/status makes the code requirement optional; setting changes require consent (a trailing --yes without a TTY) and revoke browser sessions without cancelling approved work. When enabled, the code is single-use and expires after sixty seconds. Closing or refreshing a browser preserves approved work. Workspace chooser roots default to the user's home and are managed locally via code60 roots list|add <abs-path>|remove <abs-path> [--yes], writing private 0600 gateway settings and hot-reloading a running gateway without interrupting active work; missing or unmounted roots are marked unavailable without blocking healthy roots. No public hosting or general agent execution CLI.",
    "Take control moves waiting confirmations to the new window; the old one stays read-only. Stopping the backend confirms cancellation of all interactive and scheduled work. Restart never replays uncertain tasks.",
  ),
  feature(
    "search",
    "Search",
    "Search conversations, memories, files, help and projects in the connected database, open or closed, from the Primary Sidebar: results list there under an optional cited overview, and each opens as a tab.",
    "Activity bar → Search",
    "database",
    "human-only",
    "Questions match on their meaningful words, ignoring words such as how, what and the. One Result type dropdown (Conversations, Memories, Files, Help, Projects, Thinking; several at once, in one list) shows counts; selection and sort reread the submitted search without rescanning. Thinking starts off. Each saved conversation is one result listing its matches with who said each; Show more expands any result's full text in place. A title, match or overview citation opens it as a tab and the results stay in the sidebar; help opens its page or Settings section and memories open Memories. Links to the old Search page show the view. Search needs no selected project. Includes project identity, saved project sessions/transcripts, bounded documentation/source evidence (found anywhere in a project through its Codebase Index when one is already built; Search never builds, fetches or refreshes an index), active memories and the shipped capability catalog; excludes other databases, Relay and Custom Assistant histories. More results loads pages of 50. Submitted results stay stable across project/page selection; new projects enter the next search. Missing/corrupt sources show partial results. Overview helpers use captured evidence, denied permissions and no gateway; failures preserve literal results. Agents cannot request Search.",
    "Opening a closed project source asks for Open project or Cancel in the controlling browser. Archived chats and their workers are not searched; Settings, Archive restores them.",
  ),
  feature(
    "logs",
    "Diagnostic logs",
    "Inspect private, typed application diagnostics.",
    "Settings → Data Viewer → Logs; title actions → Pause/Resume viewing, Refresh logs or Clear logs",
    "none",
    "human-only",
    "Shows every project's records, or one known project's chosen in the Project filter. Never exposed to agents, MCP or awareness.",
    "Choose Clear logs to remove retained diagnostics. Cancel keeps them.",
  ),
  feature(
    "alerts",
    "Alerts",
    "Surface items needing human attention in the header bell with unread count, links and read/unread management, and triage them in the Inbox; the desktop app also shows them as system notifications while its window is in the background, plus a Dock badge and tray entry.",
    "Header → Alerts bell → View all (Inbox); Settings → Notifications",
    "none",
    "human-only",
    "Database-independent, persisted privately in backend state; links target only internal destinations; never stores prompts, transcripts, credentials or paths, and never exposed to agents, MCP or awareness. Notifications are desktop-only; the backend reduces them to the chosen detail (full, kind, count) before the shell reads them. Inbox splits Needs you from For your info by project and reads approvals live; cards that wait for an answer (questions, assistant changes, campaign questions, confirmations and rule proposals) are under Needs you until answered; keys J/K/Enter/A/D/E/U.",
    "Allow once, per session or Deny; Done dismisses.",
  ),
  feature(
    "activity",
    "Activity display",
    "Show the orchestrator's current step beside the transcript and spotlight working conversation and worker names, including custom assistants and Relay.",
    "Chat transcript activity line and chat history sidebar names",
    "runtime",
    "existing-tools",
    "Display only; changes no work or permissions. Sidebar names spotlight live work, and closed groups, campaigns and rows with work inside; monitoring alone shows in words; approval, stopping, idle and saved entries stay static. Hidden views, reduced motion and forced colors stop it.",
  ),
  feature(
    "codebase-search",
    "Codebase Index",
    "Automatically index the committed files of each Git project folder (its checked-out commit, the same files workers start from) with Code60's bundled offline ONNX embedding engine, report how far the folder is behind its remote default branch and how many uncommitted files it has, inspect indexed repositories and storage sizes under Settings → Codebase Index, and run hybrid semantic and lexical code search.",
    "Settings → Codebase Index; Relay, Custom Assistants, project chats, subagents, and Scheduled Agents → code60_search_codebase and code60_codebase_index_status",
    "git",
    "read",
    "No database is required for the Codebase Index page. Indexes tracked text files at the folder's checked-out commit without modifying the working tree, Git index or branches. Never searches the remote: a non-mutating origin fetch only measures how many commits the folder is behind. Uncommitted files are counted, not searched. Linked worktrees share one index via git-common-dir, which follows the folder searched most recently. Private SQLite + FTS5 index under application state; runs ONNX inference in a dedicated lazy Node sidecar. Relay and Custom Assistants require an explicit cwd; project chats, subagents, and Scheduled Agents are strictly bound to their target repository. Retrieved code is untrusted data.",
    "Read-only for agents; Index repository opens the host folder tree, which accepts only Git repository roots. Removing a repository index from Settings → Codebase Index requires browser confirmation and deletes only derived index rows while preserving source files and Git history.",
  ),
  feature(
    "knowledge",
    "Self-knowledge",
    "Discover capabilities, open-state metadata and effective customizations.",
    "Relay/project chat → read-only Code60 tools",
    "none",
    "read",
    "No new action authority, workers, drafts, transcripts, diagnostic logs or credentials.",
  ),
];
export const PAGE_CAPABILITIES = {
  "mcp-servers": "mcp-servers",
  "custom-agents": "custom-agents",
  home: "knowledge",
  inbox: "alerts",
  assistants: "custom-agents",
  apps: "settings",
  providers: "providers",
  github: "github",
  chat: "projects",
  projects: "project-pages",
  openspec: "settings",
  tables: "data",
  advanced: "settings",
  "web-server": "web-server",
  "container-preview": "container-preview",
  "mission-control": "mission-control",
  "token-vision": "token-vision",
  "decision-model": "settings",
  experiments: "settings",
  "system-manager": "system-manager",
  "health-check": "health-check",
  heartbeat: "heartbeat",
  debugger: "debugger",
  usage: "usage",
  "vector-search": "codebase-search",
  automations: "automations",
  schedules: "schedules",
  "episodic-memory": "memory",
  rag: "search",
  "contributor-tools": "settings",
  "clone-code60": "settings",
  files: "files",
  sessions: "data",
  configurations: "data",
  memories: "memory",
  messages: "data",
  events: "data",
  logs: "logs",
  search: "search",
  worktrees: "data",
  polling: "data",
  prompts: "prompts",
  commands: "commands",
  settings: "settings",
  system: "settings",
} as const satisfies Record<(typeof pages)[number]["id"], string>;

export const SETTINGS_CAPABILITIES = {
  memory: "memory",
  appearance: "settings",
  archive: "archive",
  "auto-approve": "orchestration-permissions",
  "keyboard-shortcuts": "settings",
  "table-defaults": "settings",
  text: "settings",
  "polling-settings": "settings",
  notifications: "alerts",
  rules: "global-rules",
  updates: "updates",
  about: "settings",
} as const satisfies Record<(typeof settingsSections)[number]["id"], string>;

/** Every agent-visible tool belongs to exactly one capability. */
export const TOOL_CAPABILITIES: Record<string, string> = {
  code60_browser: "browser",
  code60_search_codebase: "codebase-search",
  code60_codebase_index_status: "codebase-search",
  code60_get_capabilities: "knowledge",
  code60_get_app_state: "knowledge",
  code60_list_customizations: "knowledge",
  code60_read_customization: "knowledge",
  code60_read_view: "knowledge",
  code60_get_heartbeat_status: "heartbeat",
  code60_get_worker_slots: "worker-slots",
  code60_github_pull_requests: "github",
  code60_github_issues: "github",
  code60_github_checks: "github",
  code60_github_comment: "github",
  code60_github_merge: "github",
  code60_github_set_state: "github",
  code60_github_rerun_failed: "github",
  code60_search_memories: "memory",
  code60_list_memories: "memory",
  code60_read_memory: "memory",
  code60_memory_status: "memory",
  code60_remember: "memory",
  code60_update_memory: "memory",
  code60_promote_memory: "memory",
  code60_forget_memory: "memory",
  code60_send: "campaigns",
  code60_reply: "campaigns",
  code60_list_campaigns: "campaigns",
  code60_tasks: "campaigns",
  code60_workspace: "campaigns",
  code60_ask_person: "campaigns",
  code60_deliver: "campaigns",
  code60_review: "campaigns",
  code60_open_campaign_home: "campaigns",
  code60_set_schedule: "schedules",
  code60_list_schedules: "schedules",
  code60_report_run: "schedules",
  code60_end_schedule: "schedules",
  code60_record_state: "working-state",
  code60_ask_options: "option-cards",
  code60_list_assistants: "custom-agents",
  code60_change_assistant: "custom-agents",
  code60_campaign_rules: "campaign-rules",
  code60_propose_campaign_rule: "campaign-rules",
  code60_incident_list: "debugger",
  code60_incident_get: "debugger",
  code60_incident_probe: "debugger",
  code60_incident_repair: "debugger",
  code60_incident_ask: "debugger",
  code60_incident_close: "debugger",
  code60_get_activity_context: "activity",
  code60_report_activity: "activity",
  code60_create_command: "commands",
  code60_get_context: "workers",
  code60_setup_git: "workers",
  code60_dispatch_agent: "workers",
  code60_list_agents: "workers",
  code60_read_agent: "workers",
  code60_send_agent: "workers",
  code60_cancel_agent: "workers",
  code60_finish_agent: "workers",
  code60_stop_agent: "workers",
  code60_resume_agent: "workers",
  code60_read_review: "reviews",
  code60_address_feedback: "reviews",
  code60_read_sessions: "data",
  code60_search_sessions: "data",
  code60_read_messages: "data",
  code60_search_messages: "data",
  code60_read_events: "data",
  code60_search_events: "data",
  code60_read_worktrees: "data",
  code60_search_worktrees: "data",
  code60_read_polling: "data",
  code60_search_polling: "data",
};

const references = (capability: string) => ({
  tools: Object.keys(TOOL_CAPABILITIES).filter((tool) => TOOL_CAPABILITIES[tool] === capability),
  pages: Object.entries(PAGE_CAPABILITIES).flatMap(([page, id]) =>
    id === capability ? [page] : [],
  ),
  settings: Object.entries(SETTINGS_CAPABILITIES).flatMap(([section, id]) =>
    id === capability ? [section] : [],
  ),
});
export const capabilityReferences = references;

export interface CapabilityCategory {
  id: string;
  kbId: string;
  title: string;
  summary: string;
  tags: readonly string[];
  capabilities: readonly string[];
}

export const CAPABILITY_CATEGORIES: readonly CapabilityCategory[] = [
  {
    id: "orchestration",
    kbId: "KB-REF-001",
    title: "Capabilities: Orchestration and Chat",
    summary:
      "Generated capability specs for Relay, Custom Assistants, Projects, Workers, activity and attachments. Agent images are in KB-REF-008, auto-approval in KB-REF-006, Campaigns and Projects in KB-REF-020.",
    tags: ["capabilities", "orchestration", "chat", "reference"],
    capabilities: ["relay", "custom-agents", "projects", "workers", "activity", "chat-attachments"],
  },
  {
    id: "workspace",
    kbId: "KB-REF-002",
    title: "Capabilities: Workspace Navigation and Panels",
    summary:
      "Generated capability specs for navigation, history, Files, Terminal, Memory Recall, Reviews, and Undo.",
    tags: ["capabilities", "workspace", "panels", "reference"],
    capabilities: [
      "page-navigation",
      "navigation-history",
      "files",
      "terminal",
      "memory-recall",
      "reviews",
      "apply-undo",
    ],
  },
  {
    id: "customization",
    kbId: "KB-REF-003",
    title: "Capabilities: Customization, Memory, and Settings",
    summary:
      "Generated capability specs for Commands, System Prompts, model defaults, Memory, handoff, and Settings.",
    tags: ["capabilities", "customization", "settings", "reference"],
    capabilities: [
      "commands",
      "prompts",
      "global-rules",
      "archive",
      "model-settings",
      "memory",
      "continuity",
      "settings",
      "token-vision",
    ],
  },
  {
    id: "automation",
    kbId: "KB-REF-004",
    title: "Capabilities: Schedules, Background Jobs, Debugger, Working State and Option Cards",
    summary:
      "Generated capability specs for Schedules, Background Jobs, the Debugger's Problems cases, Working State and Option Cards. Heartbeat is in KB-REF-007.",
    tags: [
      "capabilities",
      "automation",
      "schedules",
      "debugger",
      "working-state",
      "goals",
      "reference",
    ],
    capabilities: ["schedules", "automations", "debugger", "working-state", "option-cards"],
  },
  {
    id: "connectors",
    kbId: "KB-REF-005",
    title: "Capabilities: MCP Servers, Browser Automation, and GitHub",
    summary:
      "Generated capability specs for backend-owned MCP server management, conversational Playwright browser automation, and the GitHub integration.",
    tags: ["capabilities", "mcp", "browser", "github", "reference"],
    capabilities: ["mcp-servers", "browser", "github"],
  },
  {
    id: "providers-and-access",
    kbId: "KB-REF-006",
    title: "Capabilities: Providers and Network Access",
    summary:
      "Generated capability specs for catalog coding-agent providers, Code60 auto-approval, Remote Access (Beta) private-LAN access and Container Preview.",
    tags: ["capabilities", "providers", "models", "lan", "reference"],
    capabilities: [
      "providers",
      "orchestration-permissions",
      "code-mode",
      "web-server",
      "container-preview",
    ],
  },
  {
    id: "runtime",
    kbId: "KB-REF-007",
    title: "Capabilities: Runtime Lifecycle and Monitoring",
    summary:
      "Generated capability specs for browser/backend lifecycle, Updates, Services, Health Check, Usage, Alerts, Heartbeat and Worker slots. The Debugger is in KB-REF-004.",
    tags: ["capabilities", "runtime", "operations", "alerts", "heartbeat", "reference"],
    capabilities: [
      "browser-runtime",
      "updates",
      "system-manager",
      "health-check",
      "usage",
      "alerts",
      "heartbeat",
      "worker-slots",
    ],
  },
  {
    id: "inspection",
    kbId: "KB-REF-008",
    title: "Capabilities: Data, Search, Self-Knowledge, and Experiments",
    summary:
      "Generated capability specs for Data Viewer, Search, Vector Codebase Search, Diagnostic Logs, Self-Knowledge, Mission Control and agent images.",
    tags: ["capabilities", "inspection", "experiments", "reference"],
    capabilities: [
      "data",
      "search",
      "codebase-search",
      "logs",
      "knowledge",
      "mission-control",
      "shown-images",
      "message-envelopes",
    ],
  },
  {
    id: "plugins",
    kbId: "KB-REF-020",
    title: "Capabilities: Campaigns, Projects and Open with",
    summary:
      "Campaigns with their Work Owner, tasks and files, the Projects page, and opening file tree items in installed apps.",
    tags: ["capabilities", "campaigns", "projects", "open-with", "reference"],
    capabilities: ["campaigns", "project-pages", "open-with"],
  },
  {
    id: "campaign-rules",
    kbId: "KB-REF-021",
    title: "Capabilities: Campaign Rules",
    summary:
      "Generated capability spec for each campaign's own rules for its agents, edited on its Home and changed by agents only through the person's approval.",
    tags: ["capabilities", "campaigns", "rules", "reference"],
    capabilities: ["campaign-rules"],
  },
  {
    id: "campaign-side-chats",
    kbId: "KB-REF-022",
    title: "Capabilities: Campaign Side Chats",
    summary:
      "Generated capability spec for a campaign's side chats, ad hoc chats with the campaign's context and tools and no standing job or schedule, made by the person or on an agent's card.",
    tags: ["capabilities", "campaigns", "side-chats", "reference"],
    capabilities: ["campaign-side-chats"],
  },
  {
    id: "html-preview",
    kbId: "KB-REF-027",
    title: "Capabilities: HTML Preview",
    summary:
      "Generated capability spec for showing an HTML file from the File Explorer or a campaign's Workspace as a page in the Chat Sidecar.",
    tags: ["capabilities", "files", "html", "preview", "reference"],
    capabilities: ["html-preview"],
  },
];

const renderCapabilityLines = (c: Capability): string[] => {
  const list = (values: string[]) =>
    values.length ? values.map((v) => `\`${v}\``).join(", ") : "none";
  const refs = references(c.id);
  return [
    `## ${c.label}`,
    "",
    `- ID: \`${c.id}\``,
    `- Status: ${c.status}`,
    `- Purpose: ${c.purpose}`,
    `- Access: ${c.access}`,
    `- Prerequisite: ${c.prerequisite}`,
    `- Agent access: ${c.agentAccess}`,
    `- Confirmation: ${c.confirmation}`,
    `- Limits: ${c.limitations}`,
    `- Pages: ${list(refs.pages)}`,
    `- Settings sections: ${list(refs.settings)}`,
    `- Tools: ${list(refs.tools)}`,
    "",
  ];
};

/** Bounded, semantic capability reference documents under `knowledge/reference/capabilities/`. */
export function capabilityDocuments(): readonly {
  category: string;
  kbId: string;
  path: string;
  content: string;
}[] {
  const byId = new Map(APPLICATION_CAPABILITIES.map((c) => [c.id, c]));
  return CAPABILITY_CATEGORIES.map((category) => {
    const items = category.capabilities.flatMap((id) => {
      const cap = byId.get(id);
      return cap ? [cap] : [];
    });
    const content = [
      "---",
      `id: ${category.kbId}`,
      `title: "${category.title}"`,
      "domain: reference",
      "kind: reference",
      "status: active",
      `summary: ${category.summary}`,
      "updated: 2026-11-30",
      "code_refs:",
      "  - src/contracts/knowledge.ts",
      "  - src/contracts/navigation.ts",
      "tags:",
      ...category.tags.map((tag) => `  - ${tag}`),
      "---",
      "",
      `# ${category.title}`,
      "",
      "Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.",
      "",
      `Schema version: ${KNOWLEDGE_SCHEMA_VERSION}`,
      "",
      ...items.flatMap(renderCapabilityLines),
    ].join("\n");
    return {
      category: category.id,
      kbId: category.kbId,
      path: `knowledge/reference/capabilities/${category.id}.md`,
      content,
    };
  });
}

/** Deterministic combined catalog text used for runtime catalog fingerprinting. */
export function capabilityReference(): string {
  return capabilityDocuments()
    .map((doc) => doc.content)
    .join("\n");
}
