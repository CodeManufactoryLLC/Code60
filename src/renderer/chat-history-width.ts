/** Where the chat history column's chosen width is remembered between launches. */
export const chatHistoryWidthKey = "code60.chatHistoryWidth";
/** The column's width before anyone resizes it: 32rem. */
export const defaultChatHistoryWidth = 512;
export const minChatHistoryWidth = 192;
export const maxChatHistoryWidth = 560;
/** Room the conversation keeps beside the column, so a wide column never hides it. */
const conversationReserve = 360;
/** How far one arrow-key press moves the column edge. */
export const chatHistoryWidthStep = 16;

/** A stored width, or the default when nothing usable was stored. */
export function parseChatHistoryWidth(stored: string | null | undefined): number {
  const value = Number(stored);
  if (!stored || !Number.isFinite(value)) return defaultChatHistoryWidth;
  return clampChatHistoryWidth(value);
}

/**
 * Keeps a requested width between the column's limits and, when the space beside it is known,
 * leaves the conversation enough room.
 */
export function clampChatHistoryWidth(value: number, available?: number): number {
  const ceiling =
    available === undefined
      ? maxChatHistoryWidth
      : Math.min(maxChatHistoryWidth, available - conversationReserve);
  return Math.round(Math.max(minChatHistoryWidth, Math.min(ceiling, value)));
}

/** The width after a resize key press, or null for keys the handle does not take. */
export function chatHistoryWidthForKey(
  key: string,
  width: number,
  available?: number,
): number | null {
  switch (key) {
    case "ArrowLeft":
      return clampChatHistoryWidth(width - chatHistoryWidthStep, available);
    case "ArrowRight":
      return clampChatHistoryWidth(width + chatHistoryWidthStep, available);
    case "Home":
      return clampChatHistoryWidth(minChatHistoryWidth, available);
    case "End":
      return clampChatHistoryWidth(maxChatHistoryWidth, available);
    default:
      return null;
  }
}

export function loadChatHistoryWidth(): number {
  try {
    return parseChatHistoryWidth(localStorage.getItem(chatHistoryWidthKey));
  } catch {
    return defaultChatHistoryWidth;
  }
}

export function saveChatHistoryWidth(width: number): void {
  try {
    localStorage.setItem(chatHistoryWidthKey, String(width));
  } catch {
    // The width still applies for this session when browser storage is unavailable.
  }
}

/** Where the column sits now: its left edge and width, and the space it shares with the chat. */
export interface ChatHistoryRailBox {
  left: number;
  width: number;
  available: number | undefined;
}

interface MeasuredContainer {
  getBoundingClientRect(): { left?: number; right?: number; width: number };
  parentElement?: MeasuredContainer | null;
}

interface MeasuredElement {
  getBoundingClientRect(): { left: number; width: number };
  parentElement: MeasuredContainer | null;
  closest?(selector: string): MeasuredContainer | null;
}

/** Measures the rendered column, or null before it mounts. */
export function chatHistoryRailBox(rail: MeasuredElement | null): ChatHistoryRailBox | null {
  if (!rail) return null;
  const box = rail.getBoundingClientRect();
  // Inside the app sidebar, rail.parentElement is the sidebar wrapper (whose width equals the
  // rail's own width). Measure the workspace container instead so dragging can widen the sidebar.
  const sidebarParent = rail.closest?.(".app-sidebar")?.parentElement;
  if (sidebarParent) {
    const container = sidebarParent.getBoundingClientRect();
    const right = container.right ?? (container.left ?? 0) + container.width;
    return {
      left: box.left,
      width: box.width,
      available: right - box.left,
    };
  }
  return {
    left: box.left,
    width: box.width,
    available: rail.parentElement?.getBoundingClientRect().width,
  };
}

interface PointerCaptureTarget {
  setPointerCapture(pointerId: number): void;
  hasPointerCapture(pointerId: number): boolean;
  releasePointerCapture(pointerId: number): void;
}
interface ResizePointerEvent {
  button: number;
  pointerId: number;
  clientX: number;
  currentTarget: PointerCaptureTarget;
  preventDefault(): void;
}

/**
 * The column edge's drag and keyboard handlers. Dragging previews widths and saves the last one
 * when the pointer lets go; keys and double-click (which resets) save at once.
 */
export function chatHistoryResizeHandlers({
  width,
  rail,
  onWidth,
  onResizing,
}: {
  width: number;
  rail(): ChatHistoryRailBox | null;
  onWidth(width: number): void;
  onResizing(resizing: boolean): void;
}) {
  const apply = (next: number, save: boolean) => {
    onWidth(next);
    if (save) saveChatHistoryWidth(next);
  };
  return {
    onKeyDown(event: { key: string; preventDefault(): void }) {
      const next = chatHistoryWidthForKey(event.key, width, rail()?.available);
      if (next === null) return;
      event.preventDefault();
      apply(next, true);
    },
    onDoubleClick() {
      apply(defaultChatHistoryWidth, true);
    },
    onPointerDown(event: ResizePointerEvent) {
      if (event.button !== 0) return;
      event.preventDefault();
      onResizing(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: ResizePointerEvent) {
      const box = rail();
      if (!box || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      apply(clampChatHistoryWidth(event.clientX - box.left, box.available), false);
    },
    onLostPointerCapture() {
      onResizing(false);
      saveChatHistoryWidth(Math.round(rail()?.width ?? width));
    },
    onPointerUp(event: ResizePointerEvent) {
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
    },
  };
}
