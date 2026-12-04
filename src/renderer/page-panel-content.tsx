import { memo, type ReactNode } from "react";

interface PanelContentProps {
  /** The panel is not the active destination. */
  hidden: boolean;
  /** The database and project the page shows. A change re-renders even a hidden page. */
  scope: string;
  children: ReactNode;
}

/**
 * True when a page panel can skip a shell render: it was hidden, stays hidden, and still shows
 * the same database and project. Its own state and subscriptions keep working, and it renders the
 * latest props as soon as it is shown again.
 */
export function skipsHiddenRender(previous: PanelContentProps, next: PanelContentProps) {
  return previous.hidden && next.hidden && previous.scope === next.scope;
}

/**
 * Every destination stays mounted so its state survives navigation. Without this boundary, each
 * click and each snapshot would re-render every hidden page as well as the visible one.
 */
export const PagePanelContent = memo(function PagePanelContent({ children }: PanelContentProps) {
  return children;
}, skipsHiddenRender);
