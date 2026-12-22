import { z } from "zod";
import { BUILTIN_COMMANDS } from "./commands.js";
import { pinnedAdapterCommand } from "./compatibility.js";
import { pages, settingsSections } from "./navigation.js";
import { PLUGINS } from "./plugins/index.js";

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
  z.strictObject({ id: sequence, kind: z.literal("plan"), planId: uuid }),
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
      "Read bounded supported open-view content using panelId, tabId and revision from the tabs section. Only caller-owned plans/reviews and main-owned cached file previews are readable. Other chats and arbitrary files are not. Returns explicit unavailable/incomplete states. Pass the returned contentRevision when continuing at nextOffset.",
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
    "User configuration is database-independent. Project configuration requires a project and captured runtime/database identity. Project definitions shadow user IDs, including disabled/unapproved entries. New definitions are disabled. Authentication and observed connection health are separate from configured enablement and project approval. Credential references are resolved only in the backend after explicit entry. No credentials or approvals move. Playwright/Context7 templates are opt-in. Invalid files block guided saves; bounded safe malformed files can be repaired in the Edit JSON modal or reset with private preimages. Pending recovery blocks affected writes. Save preserves exact valid text; formatting is explicit and Reset reloads the latest saved file. Restore requires a reviewed valid unpinned backup and fresh revisions; absent-file backups remove the dedicated file. Reset clears this configuration, or User and this project, preserving other project files, credentials, built-ins and running work. Clearing a project may reveal User definitions; clearing User affects other projects. Enablement and approval changes affect future connections. Existing connections retain their captured revisions until explicit Disconnect or idle Reconnect. Reconnect replaces all connectors in the owning ACP session and requires provider load/resume support; otherwise start a new session. Tests initialize/discover only, require project approval, and confirm stdio command launch. Unavailable connectors warn while other tools remain usable. Credentials use macOS Keychain, Linux Secret Service or Windows Credential Manager through a bounded helper. Locked/unavailable storage never falls back silently. Explicit temporary storage lasts until backend restart or sign-out. Security-relevant definition changes require new credential review; label/enablement changes do not. OAuth requires issuer/scope/registration review, S256 and a page/revision-bound single-use callback. Supply client information or use advertised per-installation registration; no shared Code60 client or hosted authentication is provided. Sign-out revokes affected connections immediately; uncertain removal remains visible. Tool calls are never replayed after authentication failure; uncertain refresh requires reauthorization. Configuration recovery reviews every affected live scope and exact recorded state before Complete/Roll back. Closed/replaced projects, newer edits or corrupt evidence block recovery; no force or lock deletion. Verify cleanup retries only retained revoked resources, without reconnecting. Troubleshooting reports are opt-in counts/fixed codes only, with no definitions, identifiers, paths, endpoints, references or secrets. Definitions and references are excluded from awareness and agent tools.",
    "Review forms and Edit JSON changes before Save or Reset. Confirm removal, moves, backup restoration and reset after scope/inheritance review. Review exact project configuration before approval; confirm stdio tests and reviewed Disconnect/Reconnect effects. Explicitly choose persistent or temporary storage; review issuer, scopes, resource and registration before sign-in; confirm forgetting credentials or sign-out. Review captured revisions and effects before confirming Complete/Roll back; confirm owned cleanup verification. Review the safe report before copying.",
  ),
  feature(
    "page-navigation",
    "Page navigation",
    "Open pages through the sidebar, Carbon destination lists or Back and Forward.",
    "Navigation sidebar, docked in a desktop-sized window (Hide sidebar beside Back / Forward) or opened from the header menu button in a narrow one, or System / Settings lists (Home before a database is connected); workspace header → Back / Forward",
    "none",
    "human-only",
    "Inbox, Factory, Projects, Chats, Search, System and Settings are top-level buttons. Chats opens Relay and Chat History, with Custom Assistants. Chat History stays open on the Chats page, with search and New chat at the top. System and Settings list their pages. In a desktop-sized window (66rem and wider) the navigation is docked beside the page and stays open; Hide sidebar, beside Back and Forward, hides and shows it, and the browser remembers the choice. In a narrower window it opens from the header menu button as an overlay and closes when a destination is chosen, the page behind it is clicked, or Escape is pressed. Skip to main content moves focus past the navigation. Conversations keep their own actions in Chat History. Ask (Mod+K, Relay on any page), Commands (Mod+Shift+P) and Workspace are in the header. Returning browsers restore a validated view of the active database, with the Factory as the fallback once a database is connected, Relay before that. Restoring a view never sends a request or grants approval.",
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
    "Relay, project or worker chat → right sidebar → Files view dropdown → Memory Recall",
    "none",
    "human-only",
    "Database-independent in Relay and its workers. Reads only recorded IDs while visible; current saved records, not historical snapshots. Unavailable records and malformed recall notes are labelled. Editing and forgetting remain in Memories. Awareness exposes tab metadata only, never memory contents.",
    "Read-only; no retrieval or provider dispatch.",
  ),
  feature(
    "terminal",
    "Terminal",
    "Open an interactive shell tab in the right sidebar rooted in the selected agent's worktree or workspace directory.",
    "Relay, project or worker chat → right sidebar → Open Terminal (or Command Palette → Open terminal)",
    "none",
    "human-only",
    "Up to 16 concurrent PTY sessions. Each tab is pinned to the opaque target it was opened for (worker worktree, open project root, or Relay/custom assistant workspace) and keeps its shell and scrollback alive across tab, panel, and page switches. Closing a tab, closing its project, discarding its worktree, or shutting down the backend terminates owned sessions. Awareness exposes tab metadata only, never terminal I/O.",
    "Human-only; agents cannot open, read, or write interactive terminals.",
  ),
  feature(
    "relay",
    "Relay",
    "Application-wide orchestration across explicit targets. The embedded Carbon prompt line opens the selected Code60 thread. Enter sends and Shift+Enter adds a line; during a turn Enter queues and Cmd/Ctrl+Enter sends now. Stop targets the current turn and holds the queue. The conversation is preserved across restarts: scrolling up loads earlier saved messages above the live ones. Relay is the one assistant: it has every Code60 tool a project chat has, naming a known project's folder for spec, Workflow, GitHub and table tools. Relay alone answers for each Factory's result: it approves written specs, queues, continues, moves back to Ready, pulls now and answers waiting builds, with the page's checks. The Ask drawer always shows Relay. On a spec or workflow page, each message carries that page as a tag above the message field that you can remove; what only you may do (a Factory's switch and settings, a permission request's choices) stays on the page.",
    "Sidebar → Chats, or header → Ask (Mod+K)",
    "provider",
    "existing-tools",
    "Requires explicit target and direct/worktree mode; selection and history grant no authority. Every automatic message (worker results, schedule runs, briefs, questions, plans, feedback) reaches it through its mailbox, after the person's queued messages. Scroll-back reads 50 saved messages per page and shows at most the latest 500; older messages stay on disk.",
  ),
  feature(
    "custom-agents",
    "Custom Assistants",
    "Create personas: application-wide assistants with special instructions, Relay's tools and one persistent conversation each.",
    "Sidebar → Chats → Custom Assistants → New Assistant; assistant row → Actions → Edit or Archive; Archived Assistants → row → Restore",
    "none",
    "human-only",
    "Up to 64 assistants, 120-character names and 32,000-character instructions. Shared verified provider required for chat. Independent histories, workspaces, workers and memory scope; no automatic task resumption. Stop the assistant and its workers before editing. Edits refresh provider context on next human Send, preserving history. No management MCP tools.",
    "Archiving requires browser confirmation, stops only the assistant and preserves history.",
  ),
  feature(
    "projects",
    "Projects",
    "Retain independent project workspaces and conversations. New Session starts a project-bound chat.",
    "Chat History → Projects → Add Project, Chat History → New chat (Open Project Folder, New Session, Stop project work, Forget), Commands → Open project, or Commands → Open project: a stored project",
    "database",
    "read",
    "Opening a project is a human action; opening never initializes Git. Manually opening a project with no existing chats starts its first project session (startup restore does not auto-start chats). Archiving the last displayed project chat returns to Relay without creating a replacement. New Session explicitly creates an additional chat. Project chat auto-names are limited to 19 characters. Manual names and existing titles are unchanged. Stop project work stops project work and Relay workers in that folder, pauses replacement for that task/target and keeps the project open. Other folders continue. Forget stops the project's project-owned work, closes its terminals and removes the project from Code60; its folder, saved chats and runs are kept, and Add Project brings it back. Every Open or Add Project control opens the host folder tree directly, including during active runs. Stored projects appear in Commands, most recently opened first, as Open project and Forget project, with Forget all projects behind a confirmation. Relay, Custom Assistant chats, project chats, and workers are listed in Carbon's Chat History panel beside the navigation sidebar, alongside a Projects header with Add Project.",
    "Open database… and New database… open the host chooser directly, at the default Code60 databases directory when contained in configured roots. The authenticated host folder chooser is a standard Carbon tree view. It opens at the remembered parent folder of the last opened project (or the sole healthy workspace root) with that location expanded; workspace roots are its top-level entries, folders load when opened, and a long folder offers Show more. Select a folder and choose it (or select a database file to open it), and use New folder to create a folder inside the selected one; dotfolders are hidden for folder selection. Codebase Index's repository chooser uses the same tree but chooses only Git repository roots; any other folder shows Not a Git repository. Directory symlinks within configured roots traverse safely with TOCTOU checks; out-of-root symlinks and unavailable roots appear disabled with the reason as a tooltip. Code60 internal state/data directories and .git folders are hard-blocked; choosing $HOME, /, or sensitive credential/system folders asks for explicit confirmation before opening. OS EPERM/EACCES errors surface the actionable macOS Privacy & Security or POSIX guidance. Opening a closed project from Search shows a confirmation with the exact path, Git worktree readiness, non-sandbox execution notice, .mcp.json presence, and an option to turn off auto-approve before opening. Stop project work requires the Stop project work confirmation; cancelling leaves work running. Forget asks for its own Forget project confirmation naming the folder; cancelling keeps the project open and listed.",
  ),
  ...PLUGINS.map((plugin) => plugin.capability),
  feature(
    "workers",
    "Workers",
    "Delegate and follow up with owned coding agents; replies typed during a turn queue or send now.",
    "Chat, existing worker tools, and System → Data Viewer → Sessions",
    "capacity",
    "existing-tools",
    "Sessions lists every loaded project's workers and Relay's, with a project filter; New agent session asks for its project. Project workers require Git isolation with an initial commit; project chats set up Git with code60_setup_git. Idle workers use capacity. Project chats, Relay and Custom Assistants may dispatch a worktree worker with exploratory: its changes go to its own review and are never integrated automatically, and it never holds back other workers. Exploratory is refused in direct mode, and a project chat cannot mix exploratory and merged workers in one review. A worker silent for 10 minutes mid-turn, or with a permission request unanswered for 5, is reported once per turn to its owner. Results and reports go through the owner's mailbox, at its next free turn.",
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
    "plans",
    "Plans",
    "Propose and track structured, revisioned plans (goal/scope, exclusions, assumptions, ordered tasks with details and verification criteria, rounded completion percentages, and cumulative running time); use View Plan in a blank Files tab to reopen the current conversation’s latest saved plan.",
    "Chat → right sidebar → + New Tab → View Plan → existing plan tab",
    "runtime",
    "existing-tools",
    "No agent tool can accept a plan.",
    "View Plan appears beside Open Files and Open Memory Recall on blank/empty tabs only. It reopens the current session's latest existing plan without generating or accepting one. Human Accept authorizes only that revision and targets; the accepted plan reaches its conversation through that conversation's mailbox, at its next free turn. Execution time counts running intervals only; Resume adds to the saved total. Restart keeps recorded time without restoring authority or counting downtime; older executed plans may lack historical timing.",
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
    "Attach local text or code files to a project chat or Relay message; their text is delivered as labeled untrusted file content.",
    "Chat composer → bottom left → Attach files (paperclip)",
    "runtime",
    "human-only",
    "UTF-8 text only (no images or binary). At most eight attachments per message, files and saved code references combined, and 8,000 characters per file; larger, empty or non-text files are refused by name, never truncated. Text is read once when chosen and kept with the draft until Send, Remove or app restart. Only the file name and text are sent; local paths never leave the picker. History shows attached file names. Undo returns attached files unsent.",
  ),
  feature(
    "apply-undo",
    "Checkpoints and message Undo",
    "Automatically checkpoint requests and merge each settled worker turn straight into the project folder; Undo restores covered files and rewinds conversation context without resending. Merges from concurrent chats take turns and are three-way, so none overwrites another; a conflict writes nothing and goes back to the orchestrator. A changes tag above the composer opens the Changes tab.",
    "Chat → latest user message → Undo; project chat → changes tag above the composer → Changes tab",
    "runtime",
    "human-only",
    "Zero-edit requests can rewind. The request, saved-code references and attached files return unsent. Direct-folder snapshots also rewind manual edits since their checkpoint; Git metadata and Code60 state are excluded. Direct preimages and current Undo reads allow 32 MiB total regular-file contents, 10,000 entries per folder and 64 directory levels; links are unsupported. Nested children share parent coverage; adding a parent after child execution needs a new request. Checkpoints have bounded 256 MiB storage; Undo keeps the newest 100 prior requests. Interrupted Undo requires explicit recovery, even without a live provider. No automatic commit or reversal of external effects. A merge is all or nothing per worker turn. A JSON file whose line merge fails merges by key, and array entries by id or path, when both sides are written as JSON.stringify writes them. A chat working tree saved by an earlier build lands in the project once when the chat loads; a conflict keeps its branch. Relay integrates into its target automatically.",
    "Browser confirmation names request and targets, warns about replacing an unsent draft and direct-folder manual edits. Isolated conflicts block rather than overwrite newer edits.",
  ),
  feature(
    "files",
    "Files",
    "Browse files and bounded read-only previews in tabs owned by the individual chat or worker session. Select a tree row with one click. Double-click or press Enter to open a file or toggle a folder; the chevron also toggles it. The Files view dropdown selects among open views; File Explorer, Changes and Memory Recall remain available alongside its + New Tab item. File/document views have Close current tab below the header.",
    "Chat → upper-right corner of main content card → Toggle files panel",
    "runtime",
    "read",
    "Tab sets, order and selection are independent per session, retained during navigation until project close or renderer reload. Inactive panels release file subscriptions. Archived reviews remain read-only in a reachable panel. The Files view dropdown has no search field. Arrow keys/Home/End and first-letter navigation highlight choices; Enter/Space commits. Delete closes the selected view and Alt+Left/Right reorders it while the closed selector is focused. Tabs cannot be dragged. Closing the final tab leaves the panel open with the selector enabled for the main pages and + New Tab. Close appears only on file/document views, at the upper right below the header. Main-page choices do not load content until selected. Awareness can read only authorized open cached previews from the exact active file subscription, not arbitrary paths.",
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
    "One application-wide text of at most 8,000 characters. Sent at the start of each turn to Relay, Custom Assistants, project chats and their workers, Scheduled Jobs, and Workflow workers and verifiers. A change applies from the next turn of live and future sessions. The rules do not show in transcripts. The headless CLI and one-turn helpers such as chat titles do not receive the rules.",
  ),
  feature(
    "message-envelopes",
    "What was sent to an agent",
    "See who sent each prompt, the parts Code60 built it from, and the exact text the agent received.",
    "A chat, Relay or a worker's conversation → Sent by, under a prompt",
    "none",
    "read",
    "Only for prompts recorded since this was added. The text is kept with the run's records. Workflow and helper turns record the same envelope, not yet shown in the Workflow player. A spec's Ready tab says who approved it. Code60 tool calls are recorded by name, input digest and outcome.",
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
    "Show AI-generated text (assistant messages, thoughts, plans, workflow text and memories) in the Oxanium font, in a color you choose for light and dark mode.",
    "Settings → TokenVision",
    "none",
    "human-only",
    "Off by default. Local to this browser or app window and saved there; nothing is sent to the backend. Oxanium is bundled with the app. With no color chosen for a color scheme, the text uses a shade of the current theme color. Changes only how text is displayed; agents cannot read or change it.",
    "Turn on the switch, then pick a color for light mode and one for dark mode. Reset returns a mode to the theme-color shade.",
  ),
  feature(
    "mission-control",
    "Mission Control",
    "Inspect live telemetry (estimated token spend, CPU, disk, running and working agents, open Debugger cases, ACP/turn event counts) in a VS Code-style workbench of tabbed panel groups: Trends, Workflows, Events, Terminal, Heartbeat, Snapshot JSON and Event log, which can be resized, split, re-docked by dragging tabs, added, closed and maximized, with a Chat History sidebar opening chats in a docked drawer.",
    "Settings → Mission Control",
    "none",
    "read",
    "Database- and provider-independent. Samples host CPU utilization, disk space used, running/working agent counts, open Debugger cases, and per-interval ACP/turn event spikes (tool calls, thoughts, ACP payloads, turns started, turns ended) every second into a bounded 24-hour in-memory backend ring buffer plus a 200-record newest-first live event stream; cumulative estimated token spend is hydrated from local UsageStore history across selectable 30s, 1m, 2m, 5m, 15m, 1h, and 24h windows with honest pre-startup gaps; each Trends panel has its own window, metrics and curve/smoothing settings, and each window in use is fetched once. The layout persists in browser storage with Default, Monitoring and Terminal focus presets and Reset; every drag action has a keyboard path (group menu, Alt+Left/Right, Delete, focusable sashes). Terminal, Workflows and Heartbeat are single-instance. Includes a collapsible left Chat History sidebar opening chats in a narrow drawer. Telemetry RPC is read-only; no agent or MCP access.",
    "Read-only telemetry view; chat interactions in the sidebar drawer follow standard conversation confirmation rules.",
  ),
  feature(
    "github",
    "GitHub",
    "Sign in to GitHub through the Code60 GitHub App, then read the open pull requests, open issues and CI check summaries of one open project's github.com repository at a time, and comment on, merge or close them and rerun failed checks.",
    "Settings → GitHub → Sign In with GitHub; Repository (when several repositories are open); a row's actions menu → Comment, Merge, Rerun Failed Checks or Close; Actions → Disconnect; project chat → code60_github_pull_requests, code60_github_issues, code60_github_checks, code60_github_comment, code60_github_merge, code60_github_set_state, code60_github_rerun_failed",
    "none",
    "existing-tools",
    "Database- and provider-independent. Changes from the page: comment; merge only at the head commit shown; close; rerun the head commit's failed GitHub Actions runs. Each is sent once; an unanswered change is reported as unknown and the list is read again. Agents can make the same changes; Code60 asks in the chat first unless GitHub auto-approval is on in Settings → Auto-Approve (default off). Only a Factory pushes, creates or merges unasked, and it pushes with the same sign-in, to the project's github.com repository; no review, labels or logs. Supports github.com only; each repository is a project's origin remote, read locally. It shows one repository at a time: the first open one until you pick another. While shown and not paused, the page rereads about every minute and on becoming visible, in one GitHub request; reads of a repository are shared for 15 seconds; a failed background read keeps what is shown. The browser names a project only by an opaque ID, never a path. Agent tools go to every orchestrator, never workers; Relay and Custom Assistants name a known project. Sign In with GitHub shows a code to enter on GitHub. The sign-in is verified with GitHub, then stored write-only in the OS keychain (or, with consent when no keychain is usable, in backend memory until restart, or in a Code60 container in a private file in its persistent home that survives restarts); its token is sent only to api.github.com and to the Factory's push, and never reaches agents, providers, terminals or MCP connectors. Code60 reaches only repositories with its app installed. Code60 renews the token itself; the page shows when the sign-in ends and warns a week ahead. Personal access tokens are not supported; one an earlier release stored is shown as rejected until you sign in. GitHub refuses an app's push that changes .github/workflows, so such a Factory build stops in Needs attention. One read returns at most 30 open pull requests and 30 open issues; each pull request's check summary counts check runs and commit statuses. When GitHub rate-limits the token, Code60 sends nothing with it until the reset time (at most an hour); unchanged REST reads use GitHub's 304 Not Modified, which does not count. The backend also reads up to 32 known projects, open or not: each one's open pull requests, issues and 20 latest merges; a failing project leaves the rest. A failed read or refused change shows its fixed reason with GitHub's own words after it, credentials redacted and cut to 2 KiB; agent tools get the fixed reason only. Agent tools return at most 8000 characters of a body and 100 check runs, and mark GitHub text as untrusted. No GitHub Enterprise Server, multiple accounts, webhooks or background polling.",
    "Connecting and disconnecting are human-only; Disconnect asks for confirmation. Merge and Close ask in the page. An agent change asks in the chat unless GitHub auto-approval is on.",
  ),
  feature(
    "providers",
    "Providers",
    "Verify and choose coding-agent providers, starting with the built-in Code60 Agent (the default) connected by an OpenRouter API key; inspect and clear saved per-connector orchestrator and worker model defaults.",
    "Settings → Providers → More actions beside a provider → Sign in again, Disconnect or Set as Primary; Settings → Providers → Code60 Agent → OpenRouter API key",
    "none",
    "read",
    `Database-independent. Add Provider verifies catalog connectors. Code60 Agent is built in (no installation) and is listed first; Enter OpenRouter API key stores the key write-only in the OS keychain (or, with explicit consent when no keychain is usable, in backend memory until restart) and injects it as OPENROUTER_API_KEY only into that agent, whose default model is openrouter/anthropic/claude-haiku-5.5; the Providers page can replace or remove the key and shows only its status. A key supplied to the backend as OPENROUTER_API_KEY (the way to keep the agent ready across Docker container restarts) takes precedence: the backend removes it from its own environment at startup, keeps it only in memory, never stores it, the Providers page shows it as set in the backend environment and read-only, and changing it means recreating the container. After connection, choose Close or Add another provider. Standard Codex setup offers explicit installation of pinned @openai/codex@0.171.0 and device-code sign-in. The standard Claude and Codex commands launch exact ACP adapter releases (${pinnedAdapterCommand("claude")[2]} and ${pinnedAdapterCommand("codex")[2]}); saved unpinned commands from earlier releases are migrated. A non-root backend user is required; Codex and the Claude ACP adapter require npm. The controlling setup dialog alone receives temporary codes and official HTTPS sign-in links; authorization-code paste-back and the fixed Copilot private-file storage confirmation are ephemeral. Login requires enabled ChatGPT device-code authentication, then a fresh ACP probe and automatic save. Closing, reload, takeover or shutdown cancels setup without logout. Other standard harnesses offer fixed pinned installations and browser sign-in: Antigravity with code paste-back, Claude subscription or Anthropic Console with code paste-back, Copilot and Kiro device codes, Droid device pairing, and OpenCode ChatGPT or GitHub Copilot OAuth. Custom launch commands and enterprise endpoints use manual setup. Credentials and managed tools persist in the backend user's home, including the container home volume. No account switching, logout, API-key entry for other providers, or management MCP tools. Set as Primary preserves other memberships and uses saved command verification; Disconnect removes only Code60 membership and retains model defaults, history and external login. Sign in again opens setup at a connected provider's sign-in step, for when its login expired or failed: a failed or cancelled sign-in returns to that step, and success re-verifies the provider and keeps the primary, every connection and its order. It is offered for providers Code60 signs in to (not custom launch commands or the Code60 Agent, whose key has its own row). These actions require stopped interactive agent work and no setup transaction. The primary cannot disconnect until another provider is primary, except when it is the only connected provider: disconnecting it leaves no provider, keeps its saved key, and Add Provider reconnects it through first-run setup. Verified membership is not live connection health.`,
    "Installation and login are explicit human-only setup actions. Install [provider] and sign in authorizes the fixed release installation and continuation into browser login; authorization happens on the official provider website.",
  ),
  feature(
    "code-mode",
    "Code Mode",
    "Let agents reach connector tools by writing a short script, so only its result returns to the model; turn it off per provider.",
    "Settings → Providers → Code Mode beside a provider",
    "provider",
    "human-only",
    "On by default for each provider marked On in COMPATIBILITY.md; other providers keep direct connector tools and show no switch. Chats and workers only, never workflows or scheduled jobs. A change applies to sessions that start after it. Scripts run in a sandbox with no network, files or environment and reach only the tools their session already held. Code60's own state-changing tools stay direct.",
    "Approving a script approves every tool call in it. Only a person can change the switch.",
  ),
  feature(
    "model-settings",
    "Model and reasoning",
    "Set Factory model and reasoning defaults per role or override either when queueing a spec. In chats, switch between turns and save confirmed role defaults for new sessions.",
    "Projects → Settings → Factory → Build or Review. Add to Factory queue or Approve and queue → Build or Verify → Provider. Chat or worker composer → Model. Settings → Providers → Clear beside a saved model default",
    "provider",
    "human-only",
    "Only settings advertised by the provider are available. Each build keeps its settings through repairs. If a choice is unavailable, the build waits. Chat changes require an idle connected session. Busy: Available after this turn; ended: Last reported; timeout: Model unconfirmed. Defaults apply only to new sessions, model first; unavailable values produce notes, never substitutes. Orchestrator covers Relay, project chats and Custom Assistants. Workers do not follow parent changes. No changes to helpers, automation or resumed sessions.",
    "Human selection only; no model-switching MCP tool. Main derives saved values from the owned session.",
  ),
  feature(
    "memory",
    "Memory",
    "Learn and recall scoped evidence when enabled, automatically and through explicit agent tools.",
    "System → Memory; System → Data Viewer → Memories",
    "none",
    "existing-tools",
    "Memory Off disables learning/recall and every memory write tool, not session-local continuity. No memory records exposed through awareness. Relay, Custom Assistants and project chats may search, list, read, record, correct, promote and forget memories; workers receive no memory tools. Scope is derived from the calling conversation, never from tool arguments: an agent reaches its own conversation, its project and global records only. An agent cannot forget a pinned record, cannot pin or unpin one, and cannot change Memory On/Off, retention, reindexing or whole-scope forgetting. Agent writes are recorded as agent-reported and credential-scrubbed, and an explicit memory is excluded from automatic extraction.",
    "Promotion to global and forgetting ask the person through the confirmation port; a pinned record is refused before anyone is asked. Recording and correcting need no confirmation and stay visible as agent-reported in System → Memory.",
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
    "Background jobs run recurring single-prompt and workflow jobs on their own, outside any conversation. A person can no longer create or edit one; jobs saved earlier keep running, and System → Schedules lists them with Run Now, Pause, Resume and End.",
    "System → Schedules → Background Jobs; the old Scheduled Jobs link and command open Schedules.",
    "none",
    "human-only",
    "Jobs keep their schedule and run in the backend, with the same lanes (1 single-prompt job and 2 workflow jobs at a time), per-repository exclusivity and deny-by-default prompt tools; their workflows show on the Workflow tab of a spec only when they build one. Closing the browser leaves scheduled work running; stopping the backend stops it.",
    "End asks for confirmation: Cancel active work first. Saved run evidence and worktrees are kept.",
  ),
  feature(
    "schedules",
    "Schedules",
    "One system for everything timed a conversation asks for: Relay, a Custom Assistant or a project chat can set a one-time reminder, a recurring duty whose every run has its own done-when, or a goal it sees through over days or weeks. When a run comes due Code60 sends the conversation one message with the schedule's name and brief through the conversation's mailbox, at its next free turn.",
    "Relay, Custom Assistant and project chat agents → code60_set_schedule, code60_list_schedules, code60_report_run and code60_end_schedule; chat header → Timers → a timer’s options → Pause, Resume or End; System → Schedules",
    "runtime",
    "existing-tools",
    "Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or background jobs; a turn an incident brief started may only list them. At most 10 schedules per conversation, 3 of them with a goal, and 1,000 in all. A single run is 10 seconds to 7 days away; a repeating one runs every 1 minute to 7 days (15 minutes or more with a goal), or daily or weekly at a local time, and stops after its number of runs (at most 1,000) or when it is ended. Only Relay and Custom Assistants set goals, and only Relay watches a project's Factory. With only if changed, Code60 compares in code, before each run, the Factory lines of the named projects and the conversation's ended worker turns; when nothing changed Relay's run is skipped with no model turn, however long that lasts. A Custom Assistant's or project chat's run is skipped only while one of its workers is in a turn; otherwise it is sent, because Code60 could not see a change. A run that comes due again before it was sent is merged into it, never queued. A conversation can record the outcome during its scheduled turn. A project chat stops retrying an escalated update until a new run comes due. Schedules are saved with the scheduler's state and resume after a restart; a run missed while Code60 was stopped is not caught up (a missed single run is sent once), and a run that waited is sent after the restart. A Custom Assistant that is not open is opened in the background for its run. Stop or Cancel holds runs, across restarts too, until the person writes again. Undo of a request ends the schedules it set; archiving an assistant ends its schedules. The chat header shows a timer count. Timers shows the countdown, recurrence and name for each schedule. System → Schedules lists the next run, last outcome and skipped quiet runs; one the person pauses, resumes or ends is named in a notice before the conversation's next message.",
    "No confirmation in the chat: a run only sends the conversation a message, and its turn runs under the conversation's usual permissions. End on System → Schedules asks first.",
  ),
  feature(
    "workstreams",
    "Workstreams",
    "A lasting body of work in one project, run by one Work Owner agent. The Work Owner decides how work is split, starts subagents, and keeps tasks and files in a private workspace folder. The person can edit a task or a file directly, message any subagent, and approve, disagree with or ask for changes to a file the Work Owner shows. The Work Owner can have a branch reviewed independently, push it, open and update its pull request, and merge it. The person sets how far agents go without asking and how many hours they may work per day.",
    "Chats → Create Workstream; a workstream's row in Chat History opens its agents, tasks, pull requests and workspace; Actions → Limits; its Work Owner → code60_tasks, code60_workspace, code60_ask_person, code60_deliver, code60_review and code60_dispatch_agent with workstreamTask",
    "git",
    "existing-tools",
    "Only a workstream's own Work Owner has these tools. Relay, Custom Assistants, workers and other chats are refused. Subagents work on their own branches and Code60 never merges them into the project folder. Delivery needs the GitHub sign-in and a github.com origin, sends only code60/ branches and never forces a push. Actions past the limit wait for the person, one confirmation each; the default is up to a pull request. A pull request the workstream did not make always needs confirmation. After a restart or a missing answer Code60 reads GitHub before it sends anything again. The daily limit counts turns and reviews since local midnight, for the Work Owner and its subagents together; at the limit no turn starts by itself, and the person is still answered. An agent with a shell could still use the person's own GitHub sign-in, so branch protection on GitHub is the firm way to stop a merge. The workspace is outside the project's repository, beside the Code60 database, so the database must be outside the project. An edit based on an older version of a task or file is refused. At most 1,000 tasks of a workstream are read, and a task has at most 100 steps.",
    "Creating, renaming and editing need no confirmation. Delivery past the limit asks first. Archive closes the Work Owner and stops its subagents; files, tasks and branches are kept, and the workstream can be opened again.",
  ),
  feature(
    "workflows",
    "Workflows",
    "Run ordered coding tasks in dedicated worktrees of committed files, with repairs, decisions and accepted diffs tracked. Each task gets an independent verifier unless the project enables Skip independent verification in Factory settings. The Factory starts a workflow to build each spec, and a chat starts one with its Workflow tools; a person no longer creates, templates, schedules or runs workflows by hand. A capability's Delivery tab shows tasks, activity and questions. Factory workers and verifiers can exchange notes, consult the Work Owner and ask private advisers using code60_collaborate. Work Owners can send advice directly to their active build, Relay and other Work Owners in the project. Messages do not force a repair. Advice grants no authority. Active agent time shares one budget. By default, each Factory task gets a fresh verifier per round and medium and low findings pass automatically. High and critical findings and unrated rejections go to the Work Owner for focused repair or acceptance with a recorded reason. Under Projects → Settings → Factory → Review, Verify with follows the developer or uses its own provider and model settings. Override either role when queueing a spec. Review can reuse the task verifier, enforce a round limit and require resolution at or above Critical, High, Medium or Low. Enable Monotonic Scope to block only on defects the latest round introduced. Earlier defects stay in the report. At the limit the Work Owner panel lists remaining issues by priority. Only you can authorize another batch. Required checks and pull request review still apply. The Work Owner resolves blocked tasks and asks you in the capability chat only when it needs your decision.",
    "A capability → Delivery (an Inbox workflow alert and a chat's Open workflow open it there); project chat agents → code60_list_workflows, code60_read_workflow, code60_read_workflow_events, code60_save_workflow_draft, code60_delete_workflow_draft, code60_start_workflow, code60_control_workflow, code60_steer_workflow and code60_answer_workflow",
    "runtime",
    "existing-tools",
    "Every orchestrator can list and read a project's Workflows and their activity, save unstarted drafts, start a draft, and pause (now or after the running turn), resume, stop, steer or answer a question of a started Workflow. It never answers a permission request, never edits or deletes a started Workflow, never applies, merges, commits or pushes its work, A project chat reaches only its own project's Workflows, and Relay and Custom Assistants those of a known project whose folder they name; workers, Scheduled Job runs and agents inside a Workflow get none of these tools. Drafts follow the rules, limits and defaults of any workflow, start from the project folder's current branch unless the chat names one, and are replaced only at their current revision; at most 100 drafts are kept. A Workflow a chat starts runs from committed files on that branch, so uncommitted edits are not included, and its activity records the chat behind each change. The player shows run activity with tool calls collapsed until expanded, recorded execution time, accepted-task progress, scheduled provenance when triggered by a schedule and ordered task configuration/results. Pause and resume are available for all active workflows. Choose Stop workflow to stop permanently. Cancel has initial focus. Execution runs directly inside Code60 Gateway using your verified Code60 providers over ACP, with each workflow saved as run records and its accepted work as commits on its own code60 branches—no separate engine daemon, bundled runtime or separate workflow login is required. Automatic permission approvals default on; a permission request they and the workflow rules do not allow is denied, never put to you. Work continues after closing the browser while the Code60 backend stays running; stopping the backend pauses or ends active workflows. Source files, HEAD and index stay unchanged; worktrees/evidence remain. No automatic apply or Undo integration. Read-only views never start execution. One active or uncertain workflow per source checkout, except Factory builds of one project, which run side by side up to its Builds at once (1 by default) while no other workflow is active there. An existing Factory build can resume for repairs alongside another workflow in a separate worktree, within the same build limit. Each workflow needs 2 GB of free disk more for every other live workflow of its project. A workflow whose tasks carry stages and lanes works on the tasks of one stage at the same time, up to four (Tasks at once, 1 to 4), each lane in its own worktree, merges each accepted task into the workflow's branch, and lists every open question with its task. A coordinating agent takes part in such a workflow: it briefs the workers of each stage, answers a worker's question when the plan settles it, may resolve a merge conflict (a verifier then checks the result), checks each merged stage before the next one starts and may send one task back for repair, and proposes a plan change when a task fails. It never accepts a task, changes the plan or answers a permission request, and when it fails or is late the workflow goes on without it: questions in standalone workflows go to the recorded owner, or to you when no one owns it or no one takes it in time, the conflict goes back to its task as a repair, and an unchecked stage waits for your answer. A Factory worker or verifier can request advice without handing over control. Other project chats have read access only. A workflow's settings can give the verifier another verified provider than the one that does the work, give the coordinator another provider, or turn the coordinator off; every provider a workflow names must be ready before it starts, and the player's details show who verifies and coordinates; at most 100 ordered tasks with 30 checks each (when enabled, the verifier must report each check as passed. Code60 itself runs only the check command saved in a Factory's settings, in the task's folder for up to 30 minutes even if verification is skipped, and accepts the task only when it exits with 0, otherwise the task goes back to its worker with the end of the command's output; checks written in a plan are never run by Code60), repair/retry allowances 0–30 (default two), optional time limits (an agent turn timeout of up to 1,440 minutes that cancels the turn and retries in a fresh session, and a workflow time limit of up to 10,080 minutes of active running time that pauses the run and asks you for more; 0 means no limit, and time paused or waiting for input never counts), and 1,000 retained workflows within 16 MiB. A reply that is not in the required form is asked for again without using up a repair. A task that uses up its retries asks you whether to allow more instead of failing the workflow, and each answer allows as many again as the plan's retries (at least one); a workflow at its time limit is paused, and an answer or Resume allows as much time again; a workflow whose provider needs sign-in or cannot be used is paused too, uses none of its retries, and an answer or Resume tries again; a Factory build waits at these questions as well, and is never asked for a permission. Worker and verifier questions go to the Work Owner without a timed handoff or Relay incident. When the Work Owner needs input, its question and recommendation appear in Delivery. Reply in the capability chat. If the Work Owner was unavailable, choose Retry Work Owner. Standalone workflows send questions to their recorded owner first. By default the workflow decides a reached retry or time limit itself: its coordinator allows more or passes it to you with its reason, and with no coordinator answer the limit is raised once and you are asked the next time. However the coordinator answers, one task's retries and the time limit are raised at most twice before you are asked; a workflow set to ask before raising a limit asks you every time. A start is refused before anything is created when less than 2 GB of disk space is free. After Code60 restarts, running workflows go on by themselves, and a start the last process left unconfirmed is sent again (Recover remains for one that is refused). While a workflow is open, the Ask drawer (header → Ask) tells Relay which workflow you are looking at, so it can read it and its events, answer its questions (which allows more retries or time), steer its tasks, and pause, resume or stop it. Workflow details lists each limit in use: running time and each task's retries, with what is used, what is allowed and what you added. Activity is paginated with labelled excerpts above 32,768 characters per detail and a display window of 1,000 events within one million characters.",
  ),
  feature(
    "working-state",
    "Working State",
    "Relay, a Custom Assistant or a project chat records where its work stands: the goal, the phase and why it changed, the next step, approaches it tried and rejected, and what it produced, such as a pull request, branch or plan. Code60 saves the record and shows it to the chat at the start of every turn, so the chat keeps its place when it gets long, restarts or continues in a fresh session.",
    "Relay, Custom Assistant and project chat agents → code60_record_state",
    "project",
    "existing-tools",
    "Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or scheduled jobs; a chat reaches only its own record. A call gives only what changed: goal (600 characters), phase (80) and why (400), next step (400), one rejected approach and why (300 each), or one artifact as a label (120) and where it is (400). Done, with a reason, clears the record. The record keeps the newest 20 tried approaches and 20 artifacts, one per label. Each turn starts with a snapshot of at most 2,400 characters that keeps the newest entries; with nothing recorded it says how to start one. The record is saved in the chat's folder beside its plans as an append-only log of at most 4 MiB, kept across restarts; Undo of a request removes what was recorded since it. A record Code60 cannot read is never changed, and the chat is told it is unavailable. At 200,000 tokens of context, or half the model's window if smaller, Relay starts a fresh session on the same provider and model after its turn: the record carries over, its next request carries the recent conversation, and a note says the conversation was compacted.",
    "No confirmation: the record only changes what the chat is shown at the start of its own turns.",
  ),
  feature(
    "system-manager",
    "Services",
    "Inspect Backend Service scheduling health on the Services tab and active right-sidebar terminal sessions with their associated project on the Terminals tab.",
    "System → Services (Services and Terminals tabs)",
    "none",
    "human-only",
    "Services automatically checks scheduler health every two seconds (respecting global Pause polling and backing off to sixty seconds on failure), with manual refresh. The backend owns the scheduler; there is no separate service to install, start or stop. Terminals lists all live interactive shells with their project/Relay association, working directory, shell, PID, start time, and a Close control. No database is required; awareness never probes or controls services or terminals.",
    "Scheduled jobs and terminal sessions retain their own explicit controls.",
  ),
  feature(
    "health-check",
    "Health Check",
    "Inspect read-only system health across the Code60 backend, scheduler, providers, workspace stores, memory, MCP connectors, disk space and local machine context with granular per-check, category or full rechecks.",
    "System → Health Check",
    "none",
    "human-only",
    "No database is required. Header dots show Scheduler, Memory and Heartbeat. Passive checks run on page open; active provider authentication probes, embedding checksum verification and optional registry release checks run only on human request with per-check cancellation and never repair services or mutate state. Copy health report omits hostname, IP addresses, proxy hosts and filesystem paths by default unless opted in. Relay and awareness cannot run health probes or read host-identifying details.",
    "Read-only diagnostics; active probes run only on the user's request.",
  ),
  feature(
    "debugger",
    "Debugger",
    "The Problems table shows what each check detected, who has the case, its outcome, the next step and the repair and Relay history. Filter by status or expand a case for its fix, runbook and timeline. Diagnose everything runs passive Health Check probes. Code60 tries enabled local repairs and leaves unrepaired cases with you by default. Choose Ask Relay on an eligible case to send one report, Check again to repeat a probe, or Repair now for an available repair. Cases come from Health Check, Maintenance, failed jobs, workflows, agent runs and Factory specs. A spec in Needs attention or waiting on a build question gets one case after its Work Owner's step ends. A waiting case has no repair. It settles when answered, moved Back to Ready, removed from the line or deleted, or when the Factory is turned off or the project closed or forgotten. A stopped build keeps the case as Needs attention with the new fix and repair.",
    "System → Debugger",
    "none",
    "existing-tools",
    "Needs no database. Stores at most 100 open and 100 resolved cases in $XDG_STATE_HOME/code60/debugger/state.json (up to 512 KiB). Each repair runs one Maintenance action (run reconciliation, stuck run recovery, Relay and sidecar recovery, low disk guard, stale temp cleanup or clean worktree removal) under the Maintenance policy, at most 3 times per case per hour with a 2 then 10 minute backoff, one at a time. With Retry failed work on (off by default), Relay may rerun a failed scheduled job, queue a stopped Factory spec again, or install a connected provider whose executable is missing (only the release pinned in Code60, never a sign-in), once per failure. Automatically send Debugger reports to Relay starts off, including on upgrade. Turning it on allows up to 2 briefs per case (20 minutes each). Send workflow questions to Relay and Custom Assistants is separate and keeps its previous setting. Both share a limit of 12 turns a day. A brief starts a turn only when Relay is idle, connected and not stopped. A case waits 20 minutes for an unreachable Relay or 2 hours for a busy one. Sign-ins go to a person. A brief about a spec also carries its stored spec and project ids. A turn a brief starts gets no worker, plan, schedule or project authority, refused by Code60 itself; the one exception is a factory_waiting case, where it may read that project's Factory, the spec and its build's workflow, and answer the question that build waits on with code60_answer_workflow while it still waits, and no other workflow. Only the built-in Relay has the six code60_incident tools (list, get, probe, repair, ask, close), which run only the catalog repair for a case under the same switches and budget. Diagnose everything never calls a provider.",
    "Repairs never lose work or replay uncertain work; closing a case only records that a person resolved it.",
  ),
  feature(
    "heartbeat",
    "Heartbeat",
    "Inspect recurring and manual Core Heartbeat sweeps, view all eight maintenance actions with initiation, termination and duration timestamps, initiate manual or dry-run sweeps, browse recent sweep history, and configure autonomous hygiene policies.",
    "System → Maintenance and local terminal → code60 heartbeat",
    "none",
    "read",
    "No database is required. Stores bounded policy and the last 50 sweeps in $XDG_STATE_HOME/code60/heartbeat/state.json (up to 512 KiB) without consuming the 5,000-entry Scheduled Jobs execution budget. Autonomously runs passive health sweeps, reconciles dead-owner runs, stops verified orphan processes, clears verified leftover-agent blocks, restarts capped stateless sidecars, applies 2 GiB/4 GiB low-disk pause/resume hysteresis, prunes stale temp/Git metadata, and removes terminal zero-diff or already-discarded code60/* worktrees past the configured age limit (one minute by default, checked every five minutes) while preserving worktrees with edits, locks, and history. Never replays uncertain work, commits, merges, or pushes. Agents can read redacted aggregate status via code60_get_heartbeat_status without paths, hostnames, IPs, raw logs, or policy/trigger authority.",
    "Manual Run heartbeat, Dry run, Cancel, and Policy changes are human-only in System → Maintenance or local code60 heartbeat CLI.",
  ),
  feature(
    "usage",
    "Usage",
    "Monitor estimated token burn rates by provider, model and surface, inspect heavy chats and workflows, audit individual turns, and export JSON, CSV or Markdown reports.",
    "System → Usage and local terminal → code60 usage",
    "none",
    "human-only",
    "No database is required. Captures quantitative per-turn telemetry across Relay, Custom Assistants, project chats, workers, Scheduled Jobs, Workflows and background helpers using a three-tier ladder (exact ACP PromptResponse.usage, derived usage_update/tool-wave estimates, and wire-text lower bounds). Local storage under $XDG_STATE_HOME/code60/usage/usage.sqlite retains up to 90 days or 500,000 turns of counts and opaque IDs only, never prompts, replies, file paths or credentials. Read-only monitoring without spend limits or guessed dollar rate tables; never exposed to agents, MCP or awareness.",
    "Choose Clear usage history to remove retained usage rows while keeping transcripts, databases and worktrees. Cancel keeps history.",
  ),
  feature(
    "data",
    "Data Viewer",
    "Inspect saved application data.",
    "System → Data Viewer",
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
    "Project and conversation disclosures retain their own state. System follows the operating system. Appearance's Accent color picker changes or resets the default verdigris. This browser keeps one accent for both themes. Appearance's Factory page card chooses, replaces or removes a wallpaper image (20 MB at most) shown behind the Factory page, sets its Background transparency (0 to 100%, fading it into the theme's background, never the grid; off without a wallpaper), and adjusts Glass blur (0 to 20 px, 3 by default) and Glass opacity (0 to 100%, 42 by default) for stage backgrounds and spec cards. These choices stay local to this browser. Legacy decorative preferences remain stored. Keyboard Shortcuts rebinds, removes or resets any shortcut (Change, then press keys; a clash offers Replace) and imports or exports JSON; the keymap is saved in desktop preferences for browser and desktop app. Mod is Cmd on macOS and Ctrl elsewhere; Mod+K opens Ask and Mod+Shift+P Commands, custom keys kept; pages open with G then a letter within a second; plain letters never act while typing in a field, editor or terminal; keys a browser keeps, such as Mod+N, need the desktop app; Enter, arrows and Escape cannot be rebound.",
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
    "Search conversations, memories, files, help and projects in the connected database, open or closed, as one scrolling column of results under an optional cited overview.",
    "Sidebar → Search",
    "database",
    "human-only",
    "Questions match on their meaningful words, ignoring words such as how, what and the. Result-type tabs (All, Conversations, Memories, Files, Help, Projects, Thinking) show counts; type and sort reread the submitted search without rescanning. All leaves out Thinking. Each saved conversation is one result listing its matches with who said each; Show more expands any result's full text in place. A title or match opens it; help opens its page or Settings section and memories open Memories. Overview citations scroll to and expand their result. Search needs no selected project. Includes project identity, saved project sessions/transcripts, bounded documentation/source evidence (found anywhere in a project through its Codebase Index when one is already built; Search never builds, fetches or refreshes an index), active memories and the shipped capability catalog; excludes other databases, Relay and Custom Assistant histories. More results loads pages of 50. Submitted results stay stable across project/page selection; new projects enter the next search. Missing/corrupt sources show partial results. Overview helpers use captured evidence, denied permissions and no gateway; failures preserve literal results. Agents cannot request Search.",
    "Opening a closed project source asks for Open project or Cancel in the controlling browser. Archived conversations remain read-only.",
  ),
  feature(
    "logs",
    "Diagnostic logs",
    "Inspect private, typed application diagnostics.",
    "System → Data Viewer → Logs; title actions → Pause/Resume viewing, Refresh logs or Clear logs",
    "none",
    "human-only",
    "Shows every project's records, or one known project's chosen in the Project filter. Never exposed to agents, MCP or awareness.",
    "Choose Clear logs to remove retained diagnostics. Cancel keeps them.",
  ),
  feature(
    "alerts",
    "Alerts",
    "Surface items needing human attention in the header bell with unread count, links and read/unread management, and triage them in the Inbox; the desktop app also shows them as system notifications while its window is in the background, plus a Dock badge and tray entry.",
    "Header → Alerts bell; Sidebar → Inbox; Settings → Notifications",
    "none",
    "human-only",
    "Database-independent, persisted privately in backend state; links target only internal destinations; never stores prompts, transcripts, credentials or paths, and never exposed to agents, MCP or awareness. Notifications are desktop-only; the backend reduces them to the chosen detail (full, kind, count) before the shell reads them. Inbox splits Needs you from For your info by project and reads approvals live; keys J/K/Enter/A/D/E/U.",
    "Allow once, per session or Deny; Done dismisses.",
  ),
  feature(
    "activity",
    "Activity display",
    "Show the orchestrator's current step beside the transcript and spotlight working conversation and worker names, including custom assistants and Relay.",
    "Chat transcript activity line and left navigation names",
    "runtime",
    "existing-tools",
    "Presentation only; reports never change work or permissions. Sidebar names follow live connection, work and worker-monitoring states; approval, stopping, idle and saved entries stay static. Hidden views, reduced motion and forced colors disable the spotlight.",
  ),
  feature(
    "codebase-search",
    "Codebase Index",
    "Automatically index the committed files of each Git project folder (its checked-out commit, the same files workers start from) with Code60's bundled offline ONNX embedding engine, report how far the folder is behind its remote default branch and how many uncommitted files it has, inspect indexed repositories and storage sizes under System → Codebase Index, and run hybrid semantic and lexical code search.",
    "System → Codebase Index; Relay, Custom Assistants, project chats, subagents, Workflow Engine, and Scheduled Agents → code60_search_codebase and code60_codebase_index_status",
    "git",
    "read",
    "No database is required for the Codebase Index page. Indexes tracked text files at the folder's checked-out commit without modifying the working tree, Git index or branches. Never searches the remote: a non-mutating origin fetch only measures how many commits the folder is behind. Uncommitted files are counted, not searched. Linked worktrees share one index via git-common-dir, which follows the folder searched most recently. Private SQLite + FTS5 index under application state; runs ONNX inference in a dedicated lazy Node sidecar. Relay and Custom Assistants require an explicit cwd; project chats, subagents, Workflow Engine, and Scheduled Agents are strictly bound to their target repository. Retrieved code is untrusted data.",
    "Read-only for agents; Index repository opens the host folder tree, which accepts only Git repository roots. Removing a repository index from System → Codebase Index requires browser confirmation and deletes only derived index rows while preserving source files and Git history.",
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
  projects: "project-tasks",
  openspec: "specs",
  specs: "specs",
  factory: "factory",
  tables: "data",
  advanced: "settings",
  "web-server": "web-server",
  "container-preview": "container-preview",
  "mission-control": "mission-control",
  "token-vision": "token-vision",
  "decision-model": "settings",
  experiments: "settings",
  workflows: "workflows",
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
  code60_capability_files: "specs",
  code60_create_spec: "specs",
  code60_list_specs: "specs",
  code60_read_spec: "specs",
  code60_update_spec: "specs",
  code60_write_full_spec: "specs",
  code60_factory_status: "factory",
  code60_approve_spec: "factory",
  code60_factory_control: "factory",
  code60_list_spec_chats: "specs",
  code60_propose_amendment: "specs",
  code60_decide_workflow: "specs",
  code60_send: "specs",
  code60_reply: "specs",
  code60_tasks: "workstreams",
  code60_workspace: "workstreams",
  code60_ask_person: "workstreams",
  code60_deliver: "workstreams",
  code60_review: "workstreams",
  code60_list_workflows: "workflows",
  code60_read_workflow: "workflows",
  code60_read_workflow_events: "workflows",
  code60_save_workflow_draft: "workflows",
  code60_delete_workflow_draft: "workflows",
  code60_start_workflow: "workflows",
  code60_control_workflow: "workflows",
  code60_steer_workflow: "workflows",
  code60_answer_workflow: "workflows",
  code60_set_schedule: "schedules",
  code60_list_schedules: "schedules",
  code60_report_run: "schedules",
  code60_end_schedule: "schedules",
  code60_record_state: "working-state",
  code60_incident_list: "debugger",
  code60_incident_get: "debugger",
  code60_incident_probe: "debugger",
  code60_incident_repair: "debugger",
  code60_incident_ask: "debugger",
  code60_incident_close: "debugger",
  code60_get_activity_context: "activity",
  code60_report_activity: "activity",
  code60_create_command: "commands",
  code60_create_plan: "plans",
  code60_read_plan: "plans",
  code60_update_plan: "plans",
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
      "Generated capability specs for Relay, Custom Assistants, Projects, Workers, activity and file attachments; auto-approval is in KB-REF-006. The Projects page of specs is under Plugins (KB-REF-020).",
    tags: ["capabilities", "orchestration", "chat", "reference"],
    capabilities: ["relay", "custom-agents", "projects", "workers", "activity", "chat-attachments"],
  },
  {
    id: "workspace",
    kbId: "KB-REF-002",
    title: "Capabilities: Workspace Navigation and Panels",
    summary:
      "Generated capability specs for navigation, history, Files, Terminal, Memory Recall, Plans, Reviews, and Undo.",
    tags: ["capabilities", "workspace", "panels", "reference"],
    capabilities: [
      "page-navigation",
      "navigation-history",
      "files",
      "terminal",
      "memory-recall",
      "plans",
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
    title: "Capabilities: Schedules, Background Jobs, Debugger and Working State",
    summary:
      "Generated capability specs for Schedules, Background Jobs, the Debugger's Problems cases and Working State. Heartbeat is in KB-REF-007; Workflows in KB-REF-023.",
    tags: [
      "capabilities",
      "automation",
      "schedules",
      "debugger",
      "working-state",
      "goals",
      "reference",
    ],
    capabilities: ["schedules", "automations", "debugger", "working-state"],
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
      "Generated capability specs for browser/backend lifecycle, Updates, Services, Health Check, Usage, Alerts and Core Heartbeat. The Debugger is in KB-REF-004.",
    tags: ["capabilities", "runtime", "operations", "alerts", "heartbeat", "reference"],
    capabilities: [
      "browser-runtime",
      "updates",
      "system-manager",
      "health-check",
      "usage",
      "alerts",
      "heartbeat",
    ],
  },
  {
    id: "inspection",
    kbId: "KB-REF-008",
    title: "Capabilities: Data, Search, Self-Knowledge, and Experiments",
    summary:
      "Generated capability specs for Data Viewer, Search, Vector Codebase Search, Diagnostic Logs, Self-Knowledge, and Mission Control.",
    tags: ["capabilities", "inspection", "experiments", "reference"],
    capabilities: [
      "data",
      "search",
      "codebase-search",
      "logs",
      "knowledge",
      "mission-control",
      "message-envelopes",
    ],
  },
  {
    id: "plugins",
    kbId: "KB-REF-020",
    title: "Capabilities: Plugins",
    summary:
      "Workstreams with their Work Owner, tasks and files, and Projects and New spec with pending context. Specs are in KB-REF-021 and Factory in KB-REF-024.",
    tags: ["capabilities", "plugins", "reference"],
    capabilities: ["workstreams", "project-tasks"],
  },
  {
    id: "specs",
    kbId: "KB-REF-021",
    title: "Capabilities: Specs",
    summary:
      "Open specs in a dialog and search project files and Intent attachments. The Work Owner can propose active build amendments for a person to decide in chat. See KB-REF-024 for Factory.",
    tags: ["capabilities", "plugins", "specs", "reference"],
    capabilities: ["specs"],
  },
  {
    id: "factory",
    kbId: "KB-REF-024",
    title: "Capabilities: Factory",
    summary:
      "Generated capability spec for the Factory plugin, which builds approved specs under a shared agent-minute budget. Specs are in KB-REF-021.",
    tags: ["capabilities", "plugins", "factory", "reference"],
    capabilities: ["factory"],
  },
  {
    id: "workflows",
    kbId: "KB-REF-023",
    title: "Capabilities: Workflows",
    summary:
      "Generated capability spec for native multi-step Workflows inside Code60 Gateway, started by the Factory or a chat's Workflow tools and shown on a spec's Active tab.",
    tags: ["capabilities", "automation", "workflows", "reference"],
    capabilities: ["workflows"],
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
