import { Notification } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AlertRecord, AlertSeverity } from "../bridge/index.js";
import { formatAlertTime } from "./alerts.js";
import { AnchoredMenu } from "./anchored-menu.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon, type IconName } from "./icons.js";

export interface HeaderAlertsProps {
  items: readonly AlertRecord[];
  unreadCount: number;
  error?: string;
  onOpenAlert(alert: AlertRecord): void;
  onMarkRead(id: string): void;
  onMarkUnread(id: string): void;
  onMarkAllRead(): void;
  onDismiss(id: string): void;
  onClearRead(): void;
  /** Opens the Inbox page, which lists every alert with inline actions. */
  onViewAll?(): void;
}

export function severityIcon(severity: AlertSeverity): IconName {
  switch (severity) {
    case "error":
      return "error";
    case "warning":
      return "warning--alt--filled";
    case "info":
      return "information";
  }
}

export function formatAlertBadge(unreadCount: number): string | null {
  if (unreadCount <= 0) return null;
  return unreadCount > 99 ? "99+" : String(unreadCount);
}

export function AlertBellButton({
  triggerRef,
  unreadCount,
  open,
  panelId,
  onToggle,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  unreadCount: number;
  open: boolean;
  panelId: string;
  onToggle(): void;
}) {
  const badge = formatAlertBadge(unreadCount);
  const label = unreadCount > 0 ? `Alerts (${unreadCount} unread)` : "Alerts";
  return (
    <Button
      ref={triggerRef}
      size="md"
      kind="ghost"
      className="alert-bell-trigger"
      aria-label={label}
      data-tooltip="Alerts"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={onToggle}
    >
      <span className="alert-bell-icon">
        <Notification size={16} aria-hidden="true" />
        {badge && (
          <span className="alert-bell-badge" aria-hidden="true">
            {badge}
          </span>
        )}
      </span>
    </Button>
  );
}

interface RowMenuState {
  alertId: string;
  x: number;
  y: number;
  anchor: HTMLButtonElement;
  last: boolean;
}

export function AlertPopover({
  panelId,
  triggerRef,
  alerts,
  onClose,
}: {
  panelId: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  alerts: HeaderAlertsProps;
  onClose(): void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [position, setPosition] = useState<{ top: number; right: number }>({ top: 52, right: 8 });
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  const rowMenuRef = useRef(rowMenu);
  rowMenuRef.current = rowMenu;

  const activeMenuAlert = rowMenu
    ? alerts.items.find((item) => item.id === rowMenu.alertId)
    : undefined;

  useEffect(() => {
    if (rowMenu && !activeMenuAlert) setRowMenu(null);
  }, [rowMenu, activeMenuAlert]);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const right = Math.max(8, window.innerWidth - rect.right);
      const top = Math.max(8, rect.bottom + 4);
      setPosition({ top, right });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [triggerRef]);

  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Let an open row actions menu close first before dismissing the alerts popover.
      if (rowMenuRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
      triggerRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (panelRef.current?.contains(target) ||
          triggerRef.current?.contains(target) ||
          (target instanceof Element && target.closest(".alert-item-menu") !== null))
      ) {
        return;
      }
      closeRef.current();
    };
    const onBlur = () => closeRef.current();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [triggerRef]);

  const openRowMenu = (alertId: string, anchor: HTMLButtonElement, last = false) => {
    const rect = anchor.getBoundingClientRect();
    setRowMenu({ alertId, x: rect.right, y: rect.bottom + 4, anchor, last });
  };

  const hasRead = alerts.items.some((item) => item.read);

  return (
    <div
      ref={panelRef}
      id={panelId}
      className="alert-popover"
      role="dialog"
      aria-label="Alerts"
      tabIndex={-1}
      style={{ top: `${position.top}px`, right: `${position.right}px` }}
    >
      <div className="alert-popover-header">
        <h2 className="alert-popover-title">Alerts</h2>
        <div className="alert-popover-actions">
          {alerts.unreadCount > 0 && (
            <Button size="sm" kind="ghost" onClick={alerts.onMarkAllRead}>
              Mark all read
            </Button>
          )}
          {hasRead && (
            <Button size="sm" kind="ghost" onClick={alerts.onClearRead}>
              Clear read
            </Button>
          )}
        </div>
      </div>
      {alerts.error && <ErrorNotice message={alerts.error} />}
      {alerts.items.length === 0 ? (
        <p className="alert-empty">No alerts.</p>
      ) : (
        <ul className="alert-list">
          {alerts.items.map((alert) => {
            const menuExpanded = rowMenu?.alertId === alert.id;
            const menuId = `${panelId}-menu-${alert.id}`;
            return (
              <li
                key={alert.id}
                className="alert-item"
                data-read={alert.read}
                data-severity={alert.severity}
              >
                <button
                  type="button"
                  className="alert-item-link"
                  onClick={() => {
                    setRowMenu(null);
                    onClose();
                    alerts.onOpenAlert(alert);
                  }}
                >
                  <span className="alert-item-leading" aria-hidden="true">
                    <Icon
                      name={severityIcon(alert.severity)}
                      className={`alert-item-severity alert-item-severity--${alert.severity}`}
                    />
                  </span>
                  <span className="alert-item-body">
                    <span className="alert-item-title">{alert.title}</span>
                    {alert.detail && <span className="alert-item-detail">{alert.detail}</span>}
                    <span className="alert-item-meta">
                      {/* The row's weight shows whether it is read; a screen reader hears it. */}
                      <span className="sr-only">{alert.read ? "Read" : "Unread"}, </span>
                      {formatAlertTime(alert.updatedAt)}
                    </span>
                  </span>
                </button>
                <div className="alert-item-controls">
                  <button
                    type="button"
                    className="icon-button alert-item-action"
                    aria-label={`Actions for "${alert.title}"`}
                    data-tooltip="Actions"
                    aria-haspopup="menu"
                    aria-expanded={menuExpanded}
                    aria-controls={menuExpanded ? menuId : undefined}
                    onClick={(event) => {
                      if (menuExpanded) setRowMenu(null);
                      else openRowMenu(alert.id, event.currentTarget);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                      event.preventDefault();
                      openRowMenu(alert.id, event.currentTarget, event.key === "ArrowUp");
                    }}
                  >
                    <Icon name="overflow-menu--horizontal" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {alerts.onViewAll && (
        <div className="alert-popover-footer">
          <Button
            size="sm"
            kind="ghost"
            onClick={() => {
              setRowMenu(null);
              onClose();
              alerts.onViewAll?.();
            }}
          >
            View all in Inbox
          </Button>
        </div>
      )}
      {rowMenu && activeMenuAlert && (
        <AnchoredMenu
          id={`${panelId}-menu-${activeMenuAlert.id}`}
          className="alert-item-menu"
          x={rowMenu.x}
          y={rowMenu.y}
          align="end"
          anchor={rowMenu.anchor}
          initialFocus={rowMenu.last ? "last" : "first"}
          label={`Actions for "${activeMenuAlert.title}"`}
          items={[
            {
              id: "toggle-read",
              label: activeMenuAlert.read ? "Mark as unread" : "Mark as read",
              run: () =>
                activeMenuAlert.read
                  ? alerts.onMarkUnread(activeMenuAlert.id)
                  : alerts.onMarkRead(activeMenuAlert.id),
            },
            {
              id: "dismiss",
              label: "Dismiss",
              danger: true,
              run: () => alerts.onDismiss(activeMenuAlert.id),
            },
          ]}
          onClose={() => setRowMenu(null)}
        />
      )}
    </div>
  );
}
