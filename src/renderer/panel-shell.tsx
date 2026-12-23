import { type ReactNode, useLayoutEffect, useRef } from "react";

export interface PanelTab {
  id: number;
  title: string;
}

/**
 * The area a chat's selected document fills in place of the chat. Its tabs are chosen in the
 * work area's tab strip; callers own tab identity, content, and external reads. Closed, it stays
 * mounted so terminals and previews keep their state.
 */
export function PanelShell({
  tabs,
  selectedId,
  open,
  active,
  name,
  id,
  emptyLabel,
  children,
}: {
  tabs: readonly PanelTab[];
  selectedId: number | null;
  open: boolean;
  active: boolean;
  name: string;
  id: string;
  emptyLabel: string;
  children(focusContent: () => void): ReactNode;
}) {
  const content = useRef<HTMLElement>(null);
  const focus = useRef(false);
  const selected = tabs.find((tab) => tab.id === selectedId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Tab/selection updates settle pending keyboard focus after an action.
  useLayoutEffect(() => {
    if (!active || !open) return;
    // An action that replaces its own control leaves focus on the document it opened.
    if (focus.current) content.current?.focus();
    focus.current = false;
  }, [tabs, selectedId, active, open]);
  return (
    <section
      ref={content}
      id={id}
      className="file-panel"
      aria-label={selected ? `${name}: ${selected.title}` : emptyLabel}
      tabIndex={-1}
      hidden={!open}
      inert={!open}
    >
      <div className="file-panel-content">
        {children(() => {
          focus.current = true;
        })}
      </div>
    </section>
  );
}
