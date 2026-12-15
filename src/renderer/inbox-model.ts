import type {
  AlertRecord,
  ApplicationClient,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
  Snapshot,
} from "../bridge/index.js";
import { loadedProjects } from "../bridge/index.js";
import type { PendingPermission } from "../core/index.js";
import { errorMessage } from "./error-message.js";
import { pathLabel } from "./path-label.js";

/**
 * Key prefixes the alert producers give live alerts. The renderer reads them only to sort an
 * alert into a group and to find its live approval; `test/inbox-alert-keys.test.ts` keeps them in step with
 * `ALERT_PREFIXES` in `src/application/alert-producers.ts`.
 */
export const INBOX_ALERT_KEYS = {
  approval: "live:approval:",
  planDraft: "live:plan-draft:",
  signIn: "live:sign-in:",
  workflowNeedsInput: ":needs-input:",
  workflow: "live:workflow:",
} as const;

export type InboxBucket = "needs-you" | "for-info";

/** The live permission behind an approval alert, read from the snapshot and never stored. */
export interface InboxApproval {
  /** The orchestration chat run answers through its chat; a worker run answers by permission id. */
  route: "chat" | "worker";
  runId: string;
  permission: PendingPermission;
}

export interface InboxItem {
  alert: AlertRecord;
  bucket: InboxBucket;
  projectId?: string;
  approval?: InboxApproval;
}

interface InboxGroup {
  key: string;
  label: string;
  items: InboxItem[];
}

export interface InboxSection {
  bucket: InboxBucket;
  label: string;
  groups: InboxGroup[];
  count: number;
}

const INBOX_SECTION_LABELS: Record<InboxBucket, string> = {
  "needs-you": "Needs you",
  "for-info": "For your info",
};

/** Alerts that wait on a decision or a sign-in from the human, rather than reporting an outcome. */
export function inboxBucket(alert: AlertRecord): InboxBucket {
  const key = alert.dedupeKey ?? "";
  switch (alert.source) {
    case "approval":
      return "needs-you";
    case "workflow":
      return key.startsWith(INBOX_ALERT_KEYS.workflow) &&
        key.includes(INBOX_ALERT_KEYS.workflowNeedsInput)
        ? "needs-you"
        : "for-info";
    case "plan":
      return key.startsWith(INBOX_ALERT_KEYS.planDraft) ? "needs-you" : "for-info";
    case "provider":
      return "needs-you";
    default:
      return "for-info";
  }
}

/** Splits `live:approval:<runId>:<permissionId>`; permission ids never contain a colon. */
export function parseApprovalKey(
  dedupeKey: string | undefined,
): { runId: string; permissionId: string } | null {
  if (!dedupeKey?.startsWith(INBOX_ALERT_KEYS.approval)) return null;
  const rest = dedupeKey.slice(INBOX_ALERT_KEYS.approval.length);
  const split = rest.lastIndexOf(":");
  if (split <= 0 || split === rest.length - 1) return null;
  return { runId: rest.slice(0, split), permissionId: rest.slice(split + 1) };
}

type InboxSnapshot = Pick<Snapshot, "chats" | "runs" | "knownProjects">;

function snapshotRuns(snapshot: InboxSnapshot): DesktopRun[] {
  const byId = new Map<string, DesktopRun>();
  for (const project of loadedProjects(snapshot))
    for (const run of project.workerSummaries ?? []) byId.set(run.record.id, run);
  for (const run of snapshot.runs) byId.set(run.record.id, run);
  return [...byId.values()];
}

/** The permission an approval alert names, while it is still pending in the snapshot. */
export function findLiveApproval(
  alert: AlertRecord,
  snapshot: InboxSnapshot | undefined,
): InboxApproval | undefined {
  if (alert.source !== "approval" || !snapshot) return;
  const key = parseApprovalKey(alert.dedupeKey);
  if (!key) return;
  for (const chat of snapshot.chats) {
    if (chat.run?.id !== key.runId) continue;
    const permission = chat.run.pending.find((entry) => entry.id === key.permissionId);
    if (permission) return { route: "chat", runId: key.runId, permission };
  }
  for (const run of snapshotRuns(snapshot)) {
    if (run.view?.id !== key.runId) continue;
    const permission = run.view.pending.find((entry) => entry.id === key.permissionId);
    if (permission) return { route: "worker", runId: key.runId, permission };
  }
  return;
}

function projectForRun(
  id: string,
  projects: readonly OpenProject[],
  chats: readonly OrchestrationChat[],
): string | undefined {
  const chat = chats.find((entry) => entry.run?.id === id || entry.conversationId === id);
  if (chat?.kind === "relay") return;
  if (chat?.projectId) return chat.projectId;
  return projects.find((project) => project.chatIds.includes(id) || project.workerIds.includes(id))
    ?.id;
}

/**
 * The open project an alert belongs to, when its target names a spec of it or its target or
 * approval names a project run.
 */
export function alertProject(
  alert: AlertRecord,
  snapshot: InboxSnapshot | undefined,
): string | undefined {
  if (!snapshot) return;
  const projects = loadedProjects(snapshot);
  const target = alert.target;
  if (target.kind === "spec")
    return projects.some((project) => project.id === target.projectId)
      ? target.projectId
      : undefined;
  const candidates = [
    parseApprovalKey(alert.dedupeKey)?.runId,
    alert.target.kind === "conversation" ? alert.target.id : undefined,
  ];
  for (const id of candidates) {
    const project = id ? projectForRun(id, projects, snapshot.chats) : undefined;
    if (project) return project;
  }
  return;
}

/**
 * Answers a live approval through the same path the transcript uses. Only "allow" and "deny"
 * exist, and the backend maps them to the once-only options (SEC-2.2.1).
 */
export function answerInboxApproval(
  api: Pick<ApplicationClient, "action" | "orchestrationChatAction">,
  approval: InboxApproval,
  answer: "allow" | "deny",
  projectId?: string,
): Promise<unknown> {
  return approval.route === "chat"
    ? api.orchestrationChatAction({
        type: "permission",
        id: approval.runId,
        permissionId: approval.permission.id,
        answer,
      })
    : api.action({
        type: "permission",
        id: approval.permission.id,
        answer,
        ...(projectId ? { projectId } : {}),
      });
}

const OTHER_GROUP = "other";

function newestFirst(a: InboxItem, b: InboxItem): number {
  return b.alert.updatedAt.localeCompare(a.alert.updatedAt);
}

/**
 * Sorts alerts into "Needs you" then "For your info", each grouped by open project. Project
 * groups follow their newest item; alerts with no project sit last under "Other".
 */
export function buildInbox(
  alerts: readonly AlertRecord[],
  snapshot: InboxSnapshot | undefined,
): InboxSection[] {
  const labels = new Map(
    loadedProjects(snapshot ?? {}).map((project) => [project.id, pathLabel(project.path)]),
  );
  const sections: InboxSection[] = [];
  for (const bucket of ["needs-you", "for-info"] as const) {
    const items = alerts
      .filter((alert) => inboxBucket(alert) === bucket)
      .map((alert): InboxItem => {
        const projectId = alertProject(alert, snapshot);
        const approval = findLiveApproval(alert, snapshot);
        return {
          alert,
          bucket,
          ...(projectId && labels.has(projectId) ? { projectId } : {}),
          ...(approval ? { approval } : {}),
        };
      })
      .sort(newestFirst);
    if (!items.length) continue;
    const groups = new Map<string, InboxGroup>();
    for (const item of items) {
      const key = item.projectId ?? OTHER_GROUP;
      const group = groups.get(key) ?? {
        key,
        label: item.projectId ? (labels.get(item.projectId) ?? "Project") : "Other",
        items: [],
      };
      group.items.push(item);
      groups.set(key, group);
    }
    const ordered = [...groups.values()].sort((a, b) =>
      a.key === OTHER_GROUP ? 1 : b.key === OTHER_GROUP ? -1 : 0,
    );
    sections.push({
      bucket,
      label: INBOX_SECTION_LABELS[bucket],
      groups: ordered,
      count: items.length,
    });
  }
  return sections;
}

/** Alert ids in the order the page shows them, for keyboard movement. */
export function inboxOrder(sections: readonly InboxSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.alert.id)),
  );
}

export function findInboxItem(
  sections: readonly InboxSection[],
  id: string | null,
): InboxItem | undefined {
  if (!id) return;
  for (const section of sections)
    for (const group of section.groups)
      for (const item of group.items) if (item.alert.id === id) return item;
  return;
}

/**
 * Keeps the selection on the same alert while it exists. When it leaves (done, answered), the
 * selection moves to whatever now sits at its old position, so triage continues down the list.
 */
export function reconcileSelection(
  previousOrder: readonly string[],
  order: readonly string[],
  selected: string | null,
): string | null {
  if (!order.length) return null;
  if (selected && order.includes(selected)) return selected;
  if (!selected) return null;
  const index = previousOrder.indexOf(selected);
  if (index < 0) return order[0] ?? null;
  return order[Math.min(index, order.length - 1)] ?? null;
}

export function moveSelection(
  order: readonly string[],
  selected: string | null,
  delta: 1 | -1,
): string | null {
  if (!order.length) return null;
  const index = selected ? order.indexOf(selected) : -1;
  if (index < 0) return delta > 0 ? (order[0] ?? null) : (order[order.length - 1] ?? null);
  return order[Math.max(0, Math.min(order.length - 1, index + delta))] ?? null;
}

export type InboxCommand =
  | { type: "move"; delta: 1 | -1 }
  | { type: "open" }
  | { type: "allow" }
  | { type: "deny" }
  | { type: "done" }
  | { type: "toggle-read" };

export interface InboxKeyEvent {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  /** True when the key went to a text field, menu or other control that owns its keys. */
  editable?: boolean;
}

/** Single-key triage shortcuts. Modified keys and keys typed into fields are left alone. */
export function inboxCommand(event: InboxKeyEvent): InboxCommand | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.editable) return null;
  switch (event.key) {
    case "j":
    case "ArrowDown":
      return { type: "move", delta: 1 };
    case "k":
    case "ArrowUp":
      return { type: "move", delta: -1 };
    case "Enter":
    case "o":
      return { type: "open" };
    case "a":
      return { type: "allow" };
    case "d":
      return { type: "deny" };
    case "e":
      return { type: "done" };
    case "u":
      return { type: "toggle-read" };
    default:
      return null;
  }
}

export const INBOX_SHORTCUTS: readonly { keys: string; label: string }[] = [
  { keys: "J / K", label: "Next / previous" },
  { keys: "Enter", label: "Open" },
  { keys: "A", label: "Allow once" },
  { keys: "D", label: "Deny" },
  { keys: "E", label: "Done" },
  { keys: "U", label: "Read / unread" },
];

/** What a command does to the selected item, or why it does nothing. */
export type InboxEffect =
  | { type: "select"; id: string | null }
  | { type: "open"; item: InboxItem }
  | { type: "answer"; item: InboxItem; approval: InboxApproval; answer: "allow" | "deny" }
  | { type: "dismiss"; item: InboxItem }
  | { type: "mark-read"; item: InboxItem }
  | { type: "mark-unread"; item: InboxItem }
  | { type: "none" };

export function inboxEffect(
  command: InboxCommand,
  sections: readonly InboxSection[],
  selected: string | null,
): InboxEffect {
  if (command.type === "move")
    return { type: "select", id: moveSelection(inboxOrder(sections), selected, command.delta) };
  const item = findInboxItem(sections, selected);
  if (!item) return { type: "none" };
  switch (command.type) {
    case "open":
      return { type: "open", item };
    case "allow":
    case "deny":
      return item.approval
        ? { type: "answer", item, approval: item.approval, answer: command.type }
        : { type: "none" };
    case "done":
      // A pending approval leaves the inbox only by being answered.
      return item.approval ? { type: "none" } : { type: "dismiss", item };
    case "toggle-read":
      return { type: item.alert.read ? "mark-unread" : "mark-read", item };
  }
}

export interface InboxHandlers {
  select(id: string | null): void;
  open(alert: AlertRecord): void;
  answer(item: InboxItem, answer: "allow" | "deny"): void;
  dismiss(id: string): void;
  markRead(id: string): void;
  markUnread(id: string): void;
}

/** Carries out an effect; an approval already being answered is not answered twice. */
export function applyInboxEffect(
  effect: InboxEffect,
  handlers: InboxHandlers,
  answering: ReadonlySet<string> = new Set(),
): void {
  switch (effect.type) {
    case "select":
      handlers.select(effect.id);
      return;
    case "open":
      handlers.open(effect.item.alert);
      return;
    case "answer":
      if (!answering.has(effect.item.alert.id)) handlers.answer(effect.item, effect.answer);
      return;
    case "dismiss":
      handlers.dismiss(effect.item.alert.id);
      return;
    case "mark-read":
      handlers.markRead(effect.item.alert.id);
      return;
    case "mark-unread":
      handlers.markUnread(effect.item.alert.id);
      return;
    case "none":
      return;
  }
}

const OWNED_KEYS =
  'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="menuitem"], [role="listbox"]';

/** Keys typed into a field, menu or dialog belong to that control, as does Enter on a button. */
export function ownsInboxKeys(
  target: { closest(selector: string): unknown } | null,
  key: string,
): boolean {
  if (!target) return false;
  if (target.closest(OWNED_KEYS)) return true;
  return key === "Enter" && Boolean(target.closest("button, a"));
}

/** The effect a key press has, or null when the page should leave the key alone. */
export function keyboardEffect(
  event: InboxKeyEvent,
  sections: readonly InboxSection[],
  selected: string | null,
): InboxEffect | null {
  const command = inboxCommand(event);
  if (!command) return null;
  const effect = inboxEffect(command, sections, selected);
  return effect.type === "none" && command.type !== "move" ? null : effect;
}

export interface AnswerStatus {
  start(id: string): void;
  finish(id: string): void;
  fail(message: string): void;
}

/** Answers one approval, reporting progress and any failure; it never throws. */
export async function answerWithStatus(
  api: Pick<ApplicationClient, "action" | "orchestrationChatAction">,
  item: InboxItem,
  answer: "allow" | "deny",
  status: AnswerStatus,
): Promise<void> {
  if (!item.approval) return;
  const id = item.alert.id;
  status.start(id);
  try {
    await answerInboxApproval(api, item.approval, answer, item.projectId);
  } catch (cause) {
    status.fail(errorMessage(cause, "Could not answer the approval."));
  } finally {
    status.finish(id);
  }
}
