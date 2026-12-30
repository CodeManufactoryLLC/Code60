import { z } from "zod";
import { isAbsoluteLocalPath } from "../contracts/index.js";

z.config({ jitless: true });
/**
 * Version of the backend's private management protocol (`/management/*` and connection.json),
 * which the desktop shell and `code60 open` speak. The shell keeps its own copy in
 * `src/shell/protocol.ts`; a test pins the two together. The browser protocol has no number of
 * its own: a page and its backend compare their Code60 versions instead (VER-3.1.1).
 */
export const BACKEND_PROTOCOL_VERSION = 1;
export const GATEWAY_LIMITS = {
  requestBytes: 2 * 1024 * 1024,
  responseBytes: 16 * 1024 * 1024,
  streamBytes: 2 * 1024 * 1024,
  sessions: 16,
  requests: 64,
  pairingMs: 60_000,
  desktopLinkStartupMs: 15 * 60_000,
  desktopLinkPairingMs: 5 * 60_000,
  sessionMs: 12 * 60 * 60_000,
  interactionMs: 120_000,
  maxChooserMs: 30 * 60_000,
} as const;
export type PickKind = "folder" | "repository" | "database-open" | "database-create";
export const confirmationPresentation = {
  "open-project": { title: "Open project?", action: "Open project", danger: false },
  "open-search-project": { title: "Open this project?", action: "Open project", danger: false },
  "test-mcp": { title: "Test MCP server?", action: "Test connection", danger: false },
  "open-link": { title: "Open web link?", action: "Open link", danger: false },
  "share-memory": { title: "Share this memory globally?", action: "Share memory", danger: false },
  "apply-changes": { title: "Apply reviewed changes?", action: "Apply changes", danger: false },
  "recover-changes": {
    title: "Recover interrupted changes?",
    action: "Recover changes",
    danger: false,
  },
  "clear-logs": { title: "Clear logs?", action: "Clear logs", danger: true },
  "clear-usage": { title: "Clear usage history?", action: "Clear usage history", danger: true },
  "stop-backend": { title: "Stop Code60 Backend?", action: "Stop backend", danger: true },
  "stop-runs": { title: "Stop all runs?", action: "Stop all runs", danger: true },
  "remove-codebase-index": {
    title: "Remove repository index?",
    action: "Remove index",
    danger: true,
  },
  "undo-request": { title: "Undo this request?", action: "Undo request", danger: true },
  "replace-database": { title: "Replace database?", action: "Replace database", danger: true },
  "clear-history": {
    title: "Forget all projects?",
    action: "Forget all projects",
    danger: true,
  },
  "remove-project": { title: "Forget project?", action: "Forget project", danger: true },
  "stop-folder": { title: "Stop project work?", action: "Stop project work", danger: true },
  "delete-command": { title: "Delete command?", action: "Delete command", danger: true },
  "delete-archived": { title: "Delete for good?", action: "Delete", danger: true },
  "delete-project-task": { title: "Delete task?", action: "Delete task", danger: true },
  "reset-prompt": { title: "Reset prompt template?", action: "Reset template", danger: true },
  "discard-worktree": { title: "Discard this worktree?", action: "Discard worktree", danger: true },
  "enable-retention": {
    title: "Automatically delete old memories?",
    action: "Enable deletion",
    danger: true,
  },
  "forget-memories": { title: "Forget derived memories?", action: "Forget memories", danger: true },
  "archive-assistant": {
    title: "Archive custom assistant?",
    action: "Archive assistant",
    danger: true,
  },
  "pause-assistant": { title: "Pause assistant?", action: "Pause assistant", danger: false },
  "resume-assistant": { title: "Resume assistant?", action: "Resume assistant", danger: false },
  "delete-assistant": { title: "Delete assistant?", action: "Delete assistant", danger: true },
  "archive-side-chat": { title: "Archive side chat?", action: "Archive side chat", danger: true },
  "delete-side-chat": { title: "Delete side chat?", action: "Delete side chat", danger: true },
  "delete-automation": { title: "Delete automation?", action: "Delete automation", danger: true },
  "end-schedule": { title: "End schedule?", action: "End schedule", danger: true },
  "undo-changes": { title: "Undo reviewed changes?", action: "Undo changes", danger: true },
} as const;
export type ConfirmationId = keyof typeof confirmationPresentation;
export interface ProjectConfirmContext {
  path: string;
  gitStatus: "ready" | "not_repository" | "no_commits" | "missing" | "unavailable";
  gitMessage?: string;
  hasMcpConfig: boolean;
  autoApproveEnabled: boolean;
  restricted?: {
    level: "warn";
    reason: string;
  };
}
export type Interaction = { id: string; title: string; detail: string } & (
  | {
      kind: "confirm";
      presentation: ConfirmationId;
      projectContext?: ProjectConfirmContext;
      picker?: never;
    }
  | { kind: "pick"; picker: PickKind; presentation?: never; projectContext?: never }
);
type ChoiceKind = "directory" | "file" | "symlink-in-root" | "symlink-outside-root";
type ChoiceAccess = "ok" | "denied";
export type ChoiceRestriction = "none" | "blocked" | "warn";
export interface Choice {
  id: string;
  name: string;
  directory: boolean;
  kind?: ChoiceKind;
  access?: ChoiceAccess;
  restriction?: ChoiceRestriction;
  restrictionReason?: string;
  isGitRepo?: boolean;
  hasMcpConfig?: boolean;
  alreadyOpen?: boolean;
  unavailable?: boolean;
  unavailableReason?: string;
  symlinkHint?: string;
}
export interface ChooserDiagnostic {
  category: "macos-tcc" | "posix-permission";
  message: string;
  runtimePath?: string;
  folderLabel?: string;
}
export interface ChooserRootSummary {
  path: string;
  available: boolean;
  reason?: string;
}
export interface Choices {
  directory: string;
  isRootsView?: boolean;
  breadcrumbs?: { id?: string; label: string }[];
  entries: Choice[];
  truncated: boolean;
  nextOffset?: number;
  totalCount?: number;
  showHidden?: boolean;
  roots?: ChooserRootSummary[];
  diagnostic?: ChooserDiagnostic;
  currentRestriction?: { level: "blocked" | "warn"; reason: string };
  autoApproveEnabled?: boolean;
}
export const operationRequestSchema = z.strictObject({
  id: z.uuid(),
  operation: z.string().min(1).max(80),
  value: z.unknown().optional(),
});
/** Asks how an earlier operation request ended, after its response was lost. */
export const operationReceiptRequestSchema = z.strictObject({ id: z.uuid() });
export type OperationReceiptAnswer =
  | { status: "done"; result: unknown }
  | { status: "failed"; error: string }
  | { status: "missing" }
  | { status: "busy" };
export const interactionAnswerSchema = z.strictObject({
  id: z.uuid(),
  accepted: z.boolean(),
  choice: z.uuid().optional(),
  filename: z.string().min(1).max(200).optional(),
  disableAutoApprove: z.boolean().optional(),
  acknowledgeWarning: z.boolean().optional(),
});
/**
 * The Code60 version a page or backend was built from. Pages from before versions were compared
 * sent the old gateway protocol number instead, so a number is accepted only to be refused with
 * a message that says to reload.
 */
const buildVersionSchema = z.union([z.string().min(1).max(64), z.number().int()]);
type BuildVersion = z.infer<typeof buildVersionSchema>;
const describeBuild = (version: BuildVersion) =>
  typeof version === "string" ? `Code60 ${version}` : "an earlier Code60 version";
/** The refusal when a page and its backend come from different builds (VER-3.1.1, VER-8.1.1). */
export const buildMismatchMessage = (page: BuildVersion, backend: BuildVersion) =>
  `This page is from ${describeBuild(page)}, but the backend runs ${describeBuild(backend)}. Reload the page.`;
export const desktopApprovalSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("request"), version: buildVersionSchema }),
  z.strictObject({ action: z.enum(["wait", "cancel"]), id: z.uuid(), version: buildVersionSchema }),
]);
export const internetPairingSchema = z.strictObject({
  code: z.string().regex(/^[a-f0-9]{32}$/),
  version: buildVersionSchema,
});
export const pairingRequestSchema = z.strictObject({
  remember: z.boolean().optional(),
  code: z.string().regex(/^(?:[a-f0-9]{16}|[0-9]{3}-?[0-9]{3})$/),
  version: buildVersionSchema,
});
/**
 * A remembered LAN device's credential: 32 random bytes as hex, sent only in the
 * body of `/api/device`, never in a URL, cookie or header.
 */
export const lanDeviceRequestSchema = z.strictObject({
  device: z.string().regex(/^[a-f0-9]{64}$/),
  version: buildVersionSchema,
});
/** The refusal of a device credential that is unknown, forgotten or from another LAN address. */
export const lanDeviceForgottenMessage =
  "This device is no longer paired with Code60. Enter a new pairing code.";
export const connectionRequestSchema = z.strictObject({ version: buildVersionSchema });
export const connectionStatusSchema = z.strictObject({
  version: buildVersionSchema,
  requirePairing: z.boolean(),
  pairingMode: z.enum(["lan", "server", "internet"]).optional(),
  emailPairing: z.literal(true).optional(),
  serverName: z.string().min(1).max(253).optional(),
  /** Present only for a loopback page while contributor dev telemetry is on. */
  devTelemetry: z.literal(true).optional(),
});
export const pairingPolicySchema = z.strictObject({ requirePairing: z.boolean() });
const absoluteRootPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => isAbsoluteLocalPath(value) && !value.includes("\0"), {
    message: "Workspace root must be an absolute path without NUL characters.",
  });
export const rootsManagementRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("add"), path: absoluteRootPathSchema }),
  z.strictObject({ action: z.literal("remove"), path: absoluteRootPathSchema }),
]);
export type RootsManagementRequest = z.infer<typeof rootsManagementRequestSchema>;
const workspaceRootStatusSchema = z.strictObject({
  path: z.string().min(1).max(4096),
  canonical: z.string().min(1).max(4096).optional(),
  available: z.boolean(),
  reason: z.string().max(400).optional(),
});
export type WorkspaceRootStatus = z.infer<typeof workspaceRootStatusSchema>;
export const rootsStatusSchema = z.strictObject({
  roots: z.array(z.string().min(1).max(4096)).min(1).max(32),
  items: z.array(workspaceRootStatusSchema).min(1).max(32),
  live: z.boolean(),
  managedByEnv: z.boolean().optional(),
});
export type RootsStatus = z.infer<typeof rootsStatusSchema>;
export const gatewaySettingsSchema = z.strictObject({
  roots: z.array(absoluteRootPathSchema).min(1).max(32).optional(),
  requirePairing: z.boolean().optional(),
  webServerEnabled: z.boolean().optional(),
});
export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;
/** Format of `last-port.json`, the loopback port the backend reuses when it starts again. */
export const LAST_PORT_FORMAT = 1;
export const lastPortFileSchema = z.strictObject({
  format: z.literal(LAST_PORT_FORMAT),
  /** Never a privileged port. */
  port: z.number().int().min(1024).max(65535),
});
export const chooserRequestSchema = z.strictObject({
  id: z.uuid(),
  directory: z.uuid().optional(),
  createDirectory: z.string().min(1).max(200).optional(),
  filter: z.string().max(120).optional(),
  showHidden: z.boolean().optional(),
  offset: z.number().int().min(0).max(50_000).optional(),
  rootsView: z.boolean().optional(),
});
export type InteractionAnswer = z.infer<typeof interactionAnswerSchema>;
export type ChooserRequest = z.infer<typeof chooserRequestSchema>;
export interface GatewayFrame {
  sequence: number;
  event: string;
  value?: unknown;
}
export interface BrowserSession {
  server?: { maintenance?: string; name: string; deviceId: string; controller: string | null };
  /** Ephemeral page identity; never persisted as execution authority. */
  clientId?: string;
  token: string;
  generation: number;
  controlling: boolean;
  /** The backend's Code60 version; a page from another version reconnects instead of resuming. */
  version: string;
  /**
   * Only in the reply to a LAN pairing: the device credential the page keeps in origin-scoped
   * storage so new tabs and a restarted backend connect without a code. The page
   * removes it before saving the session.
   */
  device?: string;
}
