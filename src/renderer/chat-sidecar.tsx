import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AnchoredMenu } from "./anchored-menu.js";
import { Button as AppButton } from "./carbon/button.js";
import { stripFocusTarget } from "./chat-tab-strip.js";
import {
  type FileTabAction,
  type FileTabs,
  fileTabViews,
  type SidecarChoiceKind,
  sidecarChoices,
} from "./file-tabs.js";
import { Icon } from "./icons.js";
import type { SashGeometry } from "./mission-control-geometry.js";
import { type SashFactory, WorkbenchSashes } from "./mission-control-sashes.js";
import { useSelectionOrigin } from "./selection-origin.js";
import { useTabStripDrag } from "./tab-drag.js";
import { TabLabel } from "./tab-label.js";
import type { TerminalSource } from "./terminal-source.js";

export const DEFAULT_SIDECAR_RATIO = 0.38;
const MIN_PANE_PX = 220;
const MOBILE_OVERLAY_MAX_PX = 672;

export function sidecarChoiceAction(
  choice: SidecarChoiceKind,
  terminal: TerminalSource | undefined,
): FileTabAction {
  switch (choice) {
    case "campaign-home":
      return { type: "campaign-home" };
    case "explorer":
      return { type: "browse" };
    case "workspace":
      return { type: "workspace" };
    case "changes":
      return { type: "changes" };
    case "recall":
      return { type: "recall" };
    case "subagents":
      return { type: "subagents" };
    case "terminal":
      return {
        type: "terminal",
        target: terminal?.target ?? null,
        label: terminal?.label ?? "Chat",
      };
  }
}

/**
 * Keyboard handling on a focused tab in the Chat Sidecar tab strip:
 * Delete closes the focused tab; Alt+ArrowLeft/Right reorders it among all Sidecar tabs.
 */
export function sidecarRowKey(
  key: string,
  altKey: boolean,
  tabId: number | null,
  entries: readonly { id: number }[],
): FileTabAction | { type: "none" } | undefined {
  if (tabId === null) return undefined;
  if (key === "Delete") return { type: "close", id: tabId };
  if (!altKey || (key !== "ArrowLeft" && key !== "ArrowRight")) return undefined;
  const index = entries.findIndex((entry) => entry.id === tabId);
  if (index === -1) return undefined;
  const to = index + (key === "ArrowLeft" ? -1 : 1);
  return to < 0 || to >= entries.length ? { type: "none" } : { type: "move", id: tabId, to };
}

/**
 * Top tab strip of the Chat Sidecar (`2.5rem` high, level with the left ChatTabStrip).
 * When no tabs are open yet, renders an empty header strip above the New Tab empty page.
 * Once at least one tab is open, renders the tabs and a `+` button that opens a dropdown menu.
 */
export function ChatSidecarStrip({
  tabs,
  projectFiles,
  onAction,
  onChooseNew,
  choices = sidecarChoices,
}: {
  tabs: FileTabs;
  projectFiles: boolean;
  onAction(action: FileTabAction): void;
  onChooseNew(choice: SidecarChoiceKind): void;
  /** What the `+` menu offers; the shown chat's `sidecarChoicesFor`. */
  choices?: typeof sidecarChoices;
}) {
<<<<<<< HEAD
  const views = fileTabViews(tabs.entries, projectFiles);
||||||| eadea5c7e
  const views = fileTabViews(tabs.entries);
=======
  const views = fileTabViews(tabs.entries);
  const selection = useSelectionOrigin("horizontal");
>>>>>>> 5fed266f4a36ff304881ed95c874b1b9d53f8f7a
  const [announcement, setAnnouncement] = useState("");
  const drag = useTabStripDrag({
    sidecar: {
      keys: views.map((view) => String(view.id)),
      move(key, to, count) {
        onAction({ type: "move", id: Number(key), to });
        setAnnouncement(`Tab moved to position ${to + 1} of ${count}.`);
      },
    },
  });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (tabs.active === null) return;
    listRef.current
      ?.querySelector<HTMLElement>(".chat-tab[data-selected]")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [tabs.active]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const focused = event.target as HTMLElement;
    if (focused.getAttribute("role") !== "tab") return;
    const raw = focused.getAttribute("data-sidecar-tab");
    const tabId = raw === null ? null : Number(raw);
    const action = sidecarRowKey(event.key, event.altKey, tabId, tabs.entries);
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      if (action.type === "none") return;
      onAction(action);
      if (action.type === "move")
        setAnnouncement(`Tab moved to position ${action.to + 1} of ${tabs.entries.length}.`);
      return;
    }
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const target = stripFocusTarget(event.key, all.indexOf(focused), all.length);
    if (target === undefined) return;
    event.preventDefault();
    all[target]?.focus();
  };

  return (
    <div className="chat-tab-strip chat-sidecar-tab-strip" {...drag.stripProps}>
      {views.length > 0 && (
        <>
          <div
            ref={listRef}
            className="chat-tab-list"
            role="tablist"
            aria-label="Sidecar tabs"
            aria-orientation="horizontal"
            onKeyDown={onKeyDown}
          >
            {views.map((view, index) => {
              const selected = tabs.active === view.id;
              return (
                <div
                  key={view.id}
                  ref={selected ? selection : undefined}
                  className="chat-tab"
                  {...drag.itemProps("sidecar", String(view.id), index)}
                  data-selected={selected || undefined}
                >
                  <button
                    type="button"
                    role="tab"
                    className="chat-tab-button"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    data-sidecar-tab={view.id}
                    data-file-tab={view.id}
                    title={`${view.title} (Delete to close; Alt+Left/Right to reorder)`}
                    onClick={() => onAction({ type: "select", id: view.id })}
                  >
                    <Icon name={view.icon} />
                    <TabLabel text={view.label} />
                  </button>
                  <button
                    type="button"
                    className="chat-tab-close"
                    aria-label={`Close ${view.label}`}
                    tabIndex={-1}
                    onClick={() => onAction({ type: "close", id: view.id })}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            ref={addRef}
            type="button"
            className="chat-tab-add"
            aria-label="Open sidecar tab"
            title="Open sidecar tab"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(event) => {
              if (menu) {
                setMenu(null);
                return;
              }
              const bounds = event.currentTarget.getBoundingClientRect();
              setMenu({ x: bounds.right, y: bounds.bottom });
            }}
          >
            <Icon name="add" />
          </button>
          {menu && (
            <AnchoredMenu
              x={menu.x}
              y={menu.y}
              align="end"
              label="Open sidecar tab"
              anchor={addRef.current}
              onClose={() => setMenu(null)}
              items={choices.map((choice) => ({
                id: choice.kind,
                label: choice.label,
                icon: choice.icon,
                run: () => {
                  setMenu(null);
                  onChooseNew(choice.kind);
                },
              }))}
            />
          )}
        </>
      )}
      <span className="sr-only" role="status">
        {announcement}
      </span>
    </div>
  );
}

/**
 * Displayed inside the Chat Sidecar when no tabs have been opened yet (`tabs.entries.length === 0`).
 * Offers direct launch actions for File Explorer, Terminal, Changes, and Memory Recall.
 */
export function SidecarNewTabPage({
  onPick,
  choices = sidecarChoices,
}: {
  onPick(choice: SidecarChoiceKind): void;
  choices?: typeof sidecarChoices;
}) {
  return (
    <div className="file-panel-empty chat-sidecar-new-tab">
      <div className="file-panel-empty-actions chat-sidecar-new-tab-actions">
        <h2 className="chat-blank-tab-title">New Tab</h2>
        {choices.map((choice) => (
          <AppButton
            key={choice.kind}
            type="button"
            className="file-open-link chat-sidecar-choice"
            onClick={() => onPick(choice.kind)}
          >
            <Icon name={choice.icon} />
            <span>{choice.label}</span>
          </AppButton>
        ))}
      </div>
    </div>
  );
}

export function clampSidecarRatio(ratio: number, totalWidth: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SIDECAR_RATIO;
  if (totalWidth <= 0) return Math.min(0.75, Math.max(0.25, ratio));
  const minRatio = Math.min(
    0.45,
    Math.min(MIN_PANE_PX, Math.floor(totalWidth * 0.35)) / totalWidth,
  );
  return Math.min(1 - minRatio, Math.max(minRatio, ratio));
}

/**
 * Connects Monaco's vertical `Sash` (via `WorkbenchSashes`) to the full-height boundary between
 * the left chat area and the right Chat Sidecar, supporting pointer drag, double-click / Enter
 * reset, and keyboard splitter navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`).
 */
export function useSidecarSash(
  containerRef: RefObject<HTMLDivElement | null>,
  active: boolean,
): number {
  const [ratio, setRatio] = useState(DEFAULT_SIDECAR_RATIO);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [sashFactory, setSashFactory] = useState<SashFactory | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    void import("./monaco-sash.js").then(({ createSash }) => {
      if (!cancelled) setSashFactory(() => createSash);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const onResize = useCallback((_splitId: string, sizes: number[]) => {
    const left = sizes[0] ?? 0;
    const right = sizes[1] ?? 0;
    const total = left + right;
    if (total > 0) setRatio(clampSidecarRatio(right / total, total));
  }, []);

  const [sashes] = useState(() => new WorkbenchSashes(onResize));
  useEffect(() => () => sashes.dispose(), [sashes]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setBox((previous) => {
        const width = element.clientWidth;
        const height = element.clientHeight;
        return previous.width === width && previous.height === height
          ? previous
          : { width, height };
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [containerRef]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element || !sashFactory) return;
    if (!active || box.width <= MOBILE_OVERLAY_MAX_PX || box.height <= 0) {
      sashes.sync(element, sashFactory, []);
      return;
    }
    const clamped = clampSidecarRatio(ratio, box.width);
    const rightWidth = Math.round(box.width * clamped);
    const leftWidth = box.width - rightWidth;
    const minPane = Math.min(MIN_PANE_PX, Math.floor(box.width * 0.35));
    const geometry: SashGeometry = {
      id: "chat-sidecar-sash",
      splitId: "chat-sidecar-split",
      index: 0,
      orientation: "vertical",
      position: leftWidth,
      start: 0,
      length: box.height,
      sizes: [leftWidth, rightWidth],
      mins: [minPane, minPane],
      label: "Resize chat and sidecar",
    };
    sashes.sync(element, sashFactory, [geometry]);
  }, [containerRef, sashFactory, sashes, active, box.width, box.height, ratio]);

  return clampSidecarRatio(ratio, box.width);
}
