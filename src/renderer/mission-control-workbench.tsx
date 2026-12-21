import { Close, Maximize, Minimize, SplitScreen } from "@carbon/icons-react";
import { Button, OverflowMenu, OverflowMenuItem } from "@carbon/react";
import {
  type CSSProperties,
  createContext,
  type DragEvent,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  computeGeometry,
  DEFAULT_GEOMETRY_OPTIONS,
  dropEdgeAt,
  dropPreviewRect,
  type GroupGeometry,
  type Rect,
  type SashGeometry,
  STACKED_BREAKPOINT_PX,
  sizesToShares,
} from "./mission-control-geometry.js";
import {
  activateGroup,
  activatePanel,
  closePanel,
  type DockEdge,
  dockPanel,
  type GroupNode,
  groupLabel,
  listGroups,
  movePanel,
  type PanelInstance,
  panelTitle,
  setProportions,
  splitGroup,
  toggleMaximize,
  type WorkbenchLayout,
} from "./mission-control-layout.js";
import { type ResizeSplit, type SashFactory, WorkbenchSashes } from "./mission-control-sashes.js";
import {
  type ApplyLayout,
  applyTabKey,
  groupMenuActions,
  tabDropIndex,
  tabKeyAction,
} from "./mission-control-workbench-actions.js";

/** Drag data type for a Mission Control tab; other drops are ignored. */
const PANEL_MIME = "application/x-code60-mission-panel";

/** Size used before the first measurement (and when rendering on the server). */
const INITIAL_WORKBENCH_SIZE = { width: 1200, height: 720 };

export function rectStyle(rect: Rect): CSSProperties {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
}

export function tabId(panelId: string): string {
  return `mission-control-tab-${panelId}`;
}

export function panelHostId(panelId: string): string {
  return `mission-control-panel-${panelId}`;
}

interface DropTarget {
  groupId: string;
  edge: DockEdge;
}

export const WorkbenchResizing = createContext(false);

type RenderPanel = (panel: PanelInstance, visible: boolean) => ReactNode;

const PanelContent = memo(function PanelContent({
  panel,
  visible,
  renderPanel,
}: {
  panel: PanelInstance;
  visible: boolean;
  renderPanel: RenderPanel;
}) {
  return renderPanel(panel, visible);
});

export function MissionControlWorkbench({
  layout,
  onLayoutChange,
  renderPanel,
}: {
  layout: WorkbenchLayout;
  onLayoutChange: ApplyLayout;
  renderPanel: RenderPanel;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState(INITIAL_WORKBENCH_SIZE);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const stacked = size.width < STACKED_BREAKPOINT_PX;
  // Only the rectangles change during a drag. Keep the page, panel contents and menus
  // on the committed layout until release.
  const [preview, setPreview] = useState<{
    base: WorkbenchLayout;
    start: ReadonlyMap<string, GroupGeometry>;
    next: WorkbenchLayout;
    stacked: boolean;
  } | null>(null);
  // An orientation change can dispose the active sash without a pointer release.
  // Discard its preview permanently, even if the viewport switches back.
  if (preview && (preview.base !== layout || preview.stacked !== stacked)) setPreview(null);
  const placement = preview?.next ?? layout;
  const geometry = useMemo(
    () => computeGeometry(placement, size, { ...DEFAULT_GEOMETRY_OPTIONS, stacked }),
    [placement, size, stacked],
  );

  useEffect(() => {
    const element = viewportRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const update = () =>
      setSize((prev) =>
        prev.width === element.clientWidth && prev.height === element.clientHeight
          ? prev
          : { width: element.clientWidth, height: element.clientHeight },
      );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const groupRects = new Map(geometry.groups.map((group) => [group.id, group]));
  useWorkbenchSashes(rootRef, geometry.sashes, (splitId, sizes, phase) => {
    const next = setProportions(layout, splitId, sizesToShares(sizes));
    if (phase === "preview") {
      // The sash already coalesces pointer moves into one animation frame. Commit the
      // preview before that frame's layout, or React can leave it a frame behind.
      flushSync(() =>
        setPreview({ base: layout, next, stacked, start: preview?.start ?? groupRects }),
      );
    } else {
      setPreview(null);
      onLayoutChange(next);
    }
  });

  const groups = listGroups(layout.root);
  const dropGroup = drop ? groupRects.get(drop.groupId) : undefined;

  const dragPanel = useCallback(
    (event: DragEvent) => dragging ?? (event.dataTransfer.getData(PANEL_MIME) || null),
    [dragging],
  );
  const pointIn = (event: DragEvent) => {
    const box = rootRef.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };
  const endDrag = useCallback(() => {
    setDragging(null);
    setDrop(null);
  }, []);

  return (
    <div className="mission-control-workbench-viewport" ref={viewportRef}>
      <div
        ref={rootRef}
        className="mission-control-workbench"
        data-stacked={stacked ? "true" : "false"}
        data-dragging={dragging ? "true" : "false"}
        style={{ height: geometry.height }}
      >
        {groups.map((group) => {
          const box = groupRects.get(group.id);
          const start = preview?.start.get(group.id)?.body;
          const resizingWidth = Boolean(start && start.width !== box?.body.width);
          const resizing = resizingWidth || Boolean(start && start.height !== box?.body.height);
          return (
            <Fragment key={group.id}>
              {box && (
                <div
                  className="mission-control-group-header"
                  data-group={group.id}
                  data-active={layout.activeGroup === group.id ? "true" : "false"}
                  style={rectStyle(box.header)}
                >
                  <GroupHeader
                    layout={layout}
                    group={group}
                    apply={onLayoutChange}
                    onDragStart={setDragging}
                    onDragEnd={endDrag}
                    dragPanel={dragPanel}
                  />
                </div>
              )}
              {group.panels.map((panelId) => {
                const panel = layout.panels[panelId];
                if (!panel) return null;
                const visible = Boolean(box) && group.active === panelId;
                return (
                  <div
                    key={panelId}
                    id={panelHostId(panelId)}
                    className="mission-control-panel"
                    role="tabpanel"
                    aria-labelledby={tabId(panelId)}
                    data-kind={panel.kind}
                    data-resizing-width={resizingWidth || undefined}
                    data-active-group={layout.activeGroup === group.id ? "true" : "false"}
                    hidden={!visible}
                    style={box ? rectStyle(box.body) : undefined}
                    onPointerDownCapture={() =>
                      layout.activeGroup !== group.id &&
                      onLayoutChange(activateGroup(layout, group.id))
                    }
                  >
                    <WorkbenchResizing.Provider value={resizing}>
                      <PanelContent panel={panel} visible={visible} renderPanel={renderPanel} />
                    </WorkbenchResizing.Provider>
                  </div>
                );
              })}
            </Fragment>
          );
        })}

        {dragging &&
          geometry.groups.map((box) => (
            <div
              key={`drop-${box.id}`}
              className="mission-control-drop-target"
              style={rectStyle(box.body)}
              aria-hidden="true"
              onDragOver={(event) => {
                event.preventDefault();
                const point = pointIn(event);
                setDrop({ groupId: box.id, edge: dropEdgeAt(point.x, point.y, box.body) });
              }}
              onDrop={(event) => {
                event.preventDefault();
                const panelId = dragPanel(event);
                const point = pointIn(event);
                endDrag();
                if (panelId) {
                  onLayoutChange(
                    dockPanel(layout, panelId, box.id, dropEdgeAt(point.x, point.y, box.body)),
                  );
                }
              }}
            />
          ))}

        {drop && dropGroup && (
          <div
            className="mission-control-drop-preview"
            data-edge={drop.edge}
            style={rectStyle(dropPreviewRect(dropGroup.body, drop.edge))}
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}

const GroupHeader = memo(function GroupHeader({
  layout,
  group,
  apply,
  onDragStart,
  onDragEnd,
  dragPanel,
}: {
  layout: WorkbenchLayout;
  group: GroupNode;
  apply: ApplyLayout;
  onDragStart: (panelId: string) => void;
  onDragEnd: () => void;
  dragPanel: (event: DragEvent) => string | null;
}) {
  const onTabDrop = (panelId: string, index: number) => {
    onDragEnd();
    apply(movePanel(layout, panelId, group.id, index));
  };
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const maximized = layout.maximizedGroup === group.id;
  const label = groupLabel(layout, group.id);
  const focusTab = (panelId: string | undefined) =>
    panelId && tabsRef.current?.querySelector<HTMLElement>(`#${tabId(panelId)}`)?.focus();
  const menu = groupMenuActions(layout, group.id, apply);
  const canSplit = menu[0]?.[0]?.disabled !== true;

  return (
    <>
      <div
        ref={tabsRef}
        className="mission-control-tabs"
        role="tablist"
        aria-label={label}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const panelId = dragPanel(event);
          if (panelId) onTabDrop(panelId, group.panels.length);
        }}
      >
        {group.panels.map((panelId, index) => {
          const selected = group.active === panelId;
          const title = panelTitle(layout, panelId);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: the wrapper only carries drag and drop; the tab inside is the control.
            <div
              key={panelId}
              className="mission-control-tab"
              data-selected={selected ? "true" : "false"}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(PANEL_MIME, panelId);
                event.dataTransfer.effectAllowed = "move";
                // Chrome cancels a drag whose dragstart changes the DOM, so show targets next frame.
                requestAnimationFrame(() => onDragStart(panelId));
              }}
              onDragEnd={onDragEnd}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const dragged = dragPanel(event);
                const box = event.currentTarget.getBoundingClientRect();
                if (dragged)
                  onTabDrop(dragged, tabDropIndex(index, event.clientX, box.left, box.width));
              }}
            >
              <button
                type="button"
                role="tab"
                id={tabId(panelId)}
                className="mission-control-tab-button"
                aria-selected={selected}
                aria-controls={panelHostId(panelId)}
                tabIndex={selected ? 0 : -1}
                title={title}
                onClick={() => apply(activatePanel(layout, panelId))}
                onDoubleClick={() => apply(toggleMaximize(layout, group.id))}
                onKeyDown={(event) => {
                  const action = tabKeyAction(
                    event.key,
                    event.altKey,
                    index,
                    group.panels.length,
                    maximized,
                  );
                  if (!action) return;
                  event.preventDefault();
                  const result = applyTabKey(layout, group.id, panelId, index, action);
                  if (result.layout !== layout) apply(result.layout);
                  if (result.focus) queueMicrotask(() => focusTab(result.focus));
                }}
              >
                {title}
              </button>
              <button
                type="button"
                className="mission-control-tab-close"
                aria-label={`Close ${title}`}
                tabIndex={-1}
                onClick={() => apply(closePanel(layout, panelId))}
              >
                <Close size={16} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <div className="mission-control-group-actions">
        <Button
          type="button"
          kind="ghost"
          size="sm"
          hasIconOnly
          disabled={!canSplit}
          iconDescription={`Split ${label} right`}
          tooltipPosition="bottom"
          tooltipAlignment="end"
          renderIcon={SplitScreen}
          onClick={() => apply(splitGroup(layout, group.id, "right"))}
        />
        <Button
          type="button"
          kind="ghost"
          size="sm"
          hasIconOnly
          iconDescription={`${maximized ? "Restore" : "Maximize"} ${label}`}
          tooltipPosition="bottom"
          tooltipAlignment="end"
          renderIcon={maximized ? Minimize : Maximize}
          onClick={() => apply(toggleMaximize(layout, group.id))}
        />
        <OverflowMenu
          id={`${group.id}-actions`}
          aria-label={`Actions for ${label}`}
          iconDescription={`Actions for ${label}`}
          enterDelayMs={400}
          flipped
          size="sm"
        >
          {menu.flatMap((items, groupIndex) =>
            items.map((item, itemIndex) => (
              <OverflowMenuItem
                key={item.id ?? item.label}
                itemText={item.label}
                {...(item.reason ? { title: item.reason } : {})}
                hasDivider={groupIndex > 0 && itemIndex === 0}
                isDelete={item.danger === true}
                disabled={item.disabled === true}
                onClick={() => item.run()}
              />
            )),
          )}
        </OverflowMenu>
      </div>
    </>
  );
});

/**
 * Keep one Monaco Sash per split boundary inside the workbench. Monaco is loaded on demand, so the
 * server render and tests never import its window-bound modules.
 */
function useWorkbenchSashes(
  rootRef: { current: HTMLDivElement | null },
  sashes: readonly SashGeometry[],
  resize: ResizeSplit,
): void {
  const [factory, setFactory] = useState<SashFactory | null>(null);
  const resizeRef = useRef(resize);
  resizeRef.current = resize;
  const [controller] = useState(() => new WorkbenchSashes((...args) => resizeRef.current(...args)));

  useEffect(() => {
    let cancelled = false;
    void import("./monaco-sash.js").then((module) => {
      if (!cancelled) setFactory(() => module.createSash);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    if (rootRef.current && factory) controller.sync(rootRef.current, factory, sashes);
  }, [rootRef, sashes, factory, controller]);

  useLayoutEffect(() => () => controller.dispose(), [controller]);
}
