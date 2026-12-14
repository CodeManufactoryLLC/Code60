import type { Conversation } from "./chats.js";

/**
 * The user's order for project chats in Chat History: sorting, moves from the row menu and
 * keyboard, and drag and drop within one project. Pure, so it is tested without a DOM.
 */

/** Drag data type of a project chat row, so other drags (files, task cards) are ignored. */
export const CHAT_DRAG_TYPE = "application/x-code60-project-chat";

/** The rows an ordered section needs: project chats are `project-chat`, workers name their chat. */
export interface OrderedRow {
  id: string;
  kind: string;
  /** For a worker, the chat that owns it; unowned workers have none. */
  parentId?: string | undefined;
}

/**
 * Orders a project's conversations by the user's placement. Each chat keeps its workers directly
 * under it. Placed chats come first by position; chats never placed follow in their listed order,
 * so before any reorder the list is unchanged and a new chat appears where it does today, at the
 * end. Workers no chat owns stay last.
 */
export function orderChatEntries(
  entries: readonly Conversation[],
  position: (id: string) => number | undefined,
): Conversation[] {
  const blocks: { entries: Conversation[]; position: number | undefined; index: number }[] = [];
  const byId = new Map<string, Conversation[]>();
  const unowned: Conversation[] = [];
  for (const entry of entries) {
    if (entry.role === "orchestrator") {
      const block = [entry];
      byId.set(entry.id, block);
      blocks.push({ entries: block, position: position(entry.id), index: blocks.length });
    } else {
      const parent = entry.parentId ? byId.get(entry.parentId) : undefined;
      if (parent) parent.push(entry);
      else unowned.push(entry);
    }
  }
  blocks.sort((a, b) => {
    if (a.position !== undefined && b.position !== undefined)
      return a.position - b.position || a.index - b.index;
    if (a.position !== undefined) return -1;
    if (b.position !== undefined) return 1;
    return a.index - b.index;
  });
  return [...blocks.flatMap((block) => block.entries), ...unowned];
}

/** The section's project chat ids, top first: what a reorder request lists. */
export function chatOrder(rows: readonly OrderedRow[]): string[] {
  return rows.filter((row) => row.kind === "project-chat").map((row) => row.id);
}

/** `ids` with `id` moved to `index`, or undefined when that changes nothing or `id` is absent. */
export function moveChat(ids: readonly string[], id: string, index: number): string[] | undefined {
  const from = ids.indexOf(id);
  if (from < 0) return undefined;
  const to = Math.max(0, Math.min(index, ids.length - 1));
  if (to === from) return undefined;
  const result = ids.filter((entry) => entry !== id);
  result.splice(to, 0, id);
  return result;
}

export type ChatMoveKind = "up" | "down" | "top" | "bottom";

/** The order after a menu or keyboard move, or undefined when the move can't apply there. */
export function chatMove(
  ids: readonly string[],
  id: string,
  kind: ChatMoveKind,
): string[] | undefined {
  const index = ids.indexOf(id);
  if (index < 0) return undefined;
  const target =
    kind === "up" ? index - 1 : kind === "down" ? index + 1 : kind === "top" ? 0 : ids.length - 1;
  if (target < 0 || target >= ids.length) return undefined;
  return moveChat(ids, id, target);
}

const CHAT_MOVES: readonly { kind: ChatMoveKind; text: string }[] = [
  { kind: "up", text: "Move up" },
  { kind: "down", text: "Move down" },
  { kind: "top", text: "Move to top" },
  { kind: "bottom", text: "Move to bottom" },
];

/** The move a row menu action names, by its text. */
export function chatMoveForAction(action: string | undefined): ChatMoveKind | undefined {
  return CHAT_MOVES.find((move) => move.text === action)?.kind;
}

/** Row menu items for moving a chat, each disabled where it can't apply. */
export function chatMoveMenuItems(
  ids: readonly string[],
  id: string,
  pending: boolean,
): { text: string; disabled: boolean; divider?: boolean }[] {
  return CHAT_MOVES.map(({ kind, text }, index) => ({
    text,
    disabled: pending || !chatMove(ids, id, kind),
    ...(index === 0 ? { divider: true } : {}),
  }));
}

export interface ChatDrag {
  /** The section (project) the dragged chat belongs to; drops elsewhere are refused. */
  sectionId: string;
  id: string;
}

export type DropEdge = "before" | "after";

export interface ChatDrop {
  /** The project's chat order after the drop. */
  ids: string[];
  /** Where the insertion line shows: the edge of this row. */
  line: { id: string; edge: DropEdge };
}

/**
 * A drop over `overId` in section `sectionId`, at the row's top half (`before`) or bottom half
 * (`after`). Only another project chat row of the dragged chat's own section accepts it; a drop
 * after a chat lands below that chat's workers, where the line is drawn. Undefined when refused or
 * when it would change nothing.
 */
export function chatDrop(
  rows: readonly OrderedRow[],
  sectionId: string,
  drag: ChatDrag | undefined,
  overId: string,
  edge: DropEdge,
): ChatDrop | undefined {
  if (!drag || drag.sectionId !== sectionId) return undefined;
  const over = rows.findIndex((row) => row.id === overId);
  if (over < 0 || rows[over]?.kind !== "project-chat" || overId === drag.id) return undefined;
  const ids = chatOrder(rows);
  if (!ids.includes(drag.id)) return undefined;
  const rest = ids.filter((id) => id !== drag.id);
  const at = rest.indexOf(overId) + (edge === "after" ? 1 : 0);
  const next = [...rest.slice(0, at), drag.id, ...rest.slice(at)];
  if (next.every((id, index) => id === ids[index])) return undefined;
  if (edge === "before") return { ids: next, line: { id: overId, edge } };
  // The last row of the chat's block: the chat or its last worker.
  let last = over;
  while (rows[last + 1]?.parentId === overId) last++;
  return { ids: next, line: { id: rows[last]?.id ?? overId, edge } };
}

/** Which half of a row the pointer is over. */
export function dropEdge(clientY: number, rect: { top: number; height: number }): DropEdge {
  return clientY < rect.top + rect.height / 2 ? "before" : "after";
}

/**
 * Rows in `order`, each chat followed by its workers; used to show a reorder before the host
 * confirms it. Rows the order does not name keep their place after the ordered ones.
 */
export function applyChatOrder<T extends OrderedRow>(rows: readonly T[], order: readonly string[]) {
  const blocks = new Map<string, T[]>();
  const rest: T[][] = [];
  let current: T[] | undefined;
  for (const row of rows) {
    if (current && row.parentId !== undefined && row.parentId === current[0]?.id) current.push(row);
    else {
      current = [row];
      if (row.kind === "project-chat" && order.includes(row.id)) blocks.set(row.id, current);
      else rest.push(current);
    }
  }
  return [...order.flatMap((id) => blocks.get(id) ?? []), ...rest.flat()];
}
