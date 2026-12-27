import { Misuse } from "@carbon/icons-react";
import { Button, Header, HeaderName, SkipToContent } from "@carbon/react";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import type { ApplicationClient, HeaderMetrics } from "../bridge/index.js";
import code60Logo from "./agent-logos/code60.svg";
import { AlertBellButton, AlertPopover, type HeaderAlertsProps } from "./alert-bell.js";
import type { Theme } from "./appearance.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { Icon } from "./icons.js";
import { shortcutAria, shortcutTitle, useKeymap } from "./keymap.js";
import { Modal } from "./modal.js";
import {
  isSettingsSection,
  pageAvailable,
  pageDefinitions,
  settingsLabels,
  startPage,
} from "./navigation.js";
import { NAVIGATION_DOCK_BUTTON_ID, SIDEBAR_ID } from "./navigation-dock.js";
import { sidebarPageElementId, sidebarRowOf } from "./navigation-tree.js";
import { type PrimarySidebarViewId, shownSidebarView } from "./primary-sidebar-views.js";
import type { ServiceDot } from "./service-status.js";
import type { PageId, PageTabs, SettingsSectionId } from "./tabs.js";

const HEADER_REFRESH_MS = 2_000;

/** The disk reading as the header shows it: a whole percentage. */
const diskShown = (metrics: HeaderMetrics | null) =>
  metrics?.diskUsedPercent == null ? null : `${Math.round(metrics.diskUsedPercent)}%`;

const sameReadings = (a: HeaderMetrics | null, b: HeaderMetrics | null) =>
  a?.workingAgents === b?.workingAgents &&
  a?.runningAgents === b?.runningAgents &&
  diskShown(a) === diskShown(b);

/** Reads the metrics while the page shows, and reports them when what the header shows changes. */
export function pollHeaderMetrics(
  read: NonNullable<ApplicationClient["headerMetrics"]>,
  setMetrics: (metrics: HeaderMetrics | null) => void,
) {
  let live = true;
  let pending = false;
  let shown: { value: HeaderMetrics | null } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    clearTimeout(timer);
    if (document.hidden || pending) return;
    pending = true;
    // A failed read keeps the last readings on show; the next poll tries again.
    const sample = await read().then(
      (value) => ({ value }),
      () => undefined,
    );
    pending = false;
    if (!live || document.hidden) return;
    if (sample && !(shown && sameReadings(shown.value, sample.value))) {
      shown = sample;
      setMetrics(sample.value);
    }
    timer = setTimeout(refresh, HEADER_REFRESH_MS);
  };
  document.addEventListener("visibilitychange", refresh);
  void refresh();
  return () => {
    live = false;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}

function HeaderReadings({
  read,
  projects,
  worktrees,
}: {
  read: ApplicationClient["headerMetrics"];
  projects: number | undefined;
  worktrees: number | null | undefined;
}) {
  const [metrics, setMetrics] = useState<HeaderMetrics | null>(null);
  useEffect(() => read && pollHeaderMetrics(read, setMetrics), [read]);
  return <HeaderCounts metrics={read ? metrics : null} worktrees={worktrees} projects={projects} />;
}

export function HeaderCounts({
  metrics,
  projects,
  worktrees,
}: {
  metrics: HeaderMetrics | null;
  projects: number | undefined;
  worktrees: number | null | undefined;
}) {
  const readings = [
    [
      "ai-agent",
      "Working agents / active agents",
      metrics && `${metrics.workingAgents}/${metrics.runningAgents}`,
    ],
    ["branch", "Number of worktrees", worktrees],
    ["database", "Disk space used", diskShown(metrics)],
    ["folder", "Number of projects", projects],
  ] as const;
  return (
    <div className="header-counts">
      {readings.map(([icon, label, value]) => (
        <span
          key={icon}
          role="img"
          title={label}
          aria-label={`${label}: ${value ?? "Unavailable"}`}
        >
          <Icon name={icon} />
          {value ?? "…"}
        </span>
      ))}
    </div>
  );
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
}

function windowControlsOverlay(): WindowControlsOverlay | undefined {
  return (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlay })
    .windowControlsOverlay;
}

/**
 * Whether the page runs under a window-controls overlay: the desktop app hides the system title
 * bar and draws only the window controls over the header, which then stands in for the title bar.
 * Read at once, so the first frame never shows, then drops, the header's wordmark.
 */
function useWindowControlsOverlay(): boolean {
  const [visible, setVisible] = useState(() => windowControlsOverlay()?.visible ?? false);
  useEffect(() => {
    const overlay = windowControlsOverlay();
    if (!overlay) return;
    const update = () => setVisible(overlay.visible);
    update();
    overlay.addEventListener("geometrychange", update);
    return () => overlay.removeEventListener("geometrychange", update);
  }, []);
  return visible;
}

/** Where each status dot leads: the page that shows and controls that service. */
export const statusDestinations = {
  backend: "system-manager",
  scheduler: "system-manager",
  memory: "memory",
  heartbeat: "heartbeat",
} as const satisfies Record<"backend" | ServiceDot["id"], PageId | SettingsSectionId>;
type StatusDestination = (typeof statusDestinations)[keyof typeof statusDestinations];

/** The click handler for a status dot, or none while its page is unavailable. */
export function statusOpener(
  to: StatusDestination,
  database: string | null,
  actions: {
    close(): void;
    onSelect(id: PageId): void;
    onSettingsSectionSelect(id: SettingsSectionId | null): void;
  },
): (() => void) | undefined {
  if (!isSettingsSection(to) && !pageAvailable(to, database)) return undefined;
  return () => {
    actions.close();
    if (isSettingsSection(to)) {
      actions.onSettingsSectionSelect(to);
      actions.onSelect("settings");
    } else actions.onSelect(to);
  };
}

function destinationLabel(id: StatusDestination): string {
  return isSettingsSection(id) ? `${settingsLabels[id]} settings` : pageDefinitions[id].label;
}

/**
 * A header status mark. With `open` it is a button that leads to the service's page; the status
 * words stay in a live region inside it, so a change is announced without moving focus.
 */
function StatusMark({
  className,
  label,
  open,
  children,
  ...data
}: {
  className: string;
  label: string;
  open?: { to: StatusDestination; go(): void } | undefined;
  children: ReactNode;
} & Record<`data-${string}`, string | boolean>) {
  if (!open)
    return (
      <span role="status" className={className} data-tooltip={label} {...data}>
        {children}
        <span className="sr-only">{label}</span>
      </span>
    );
  const action = `Open ${destinationLabel(open.to)}`;
  // A summary that already ends its sentence needs no second full stop before the action.
  const stop = /[.…]$/.test(label) ? "" : ".";
  return (
    <button
      type="button"
      className={className}
      data-tooltip={`${label}${stop} ${action}.`}
      onClick={open.go}
      {...data}
    >
      {children}
      <span role="status" className="sr-only">
        {label}
      </span>
      <span className="sr-only">
        {stop} {action}
      </span>
    </button>
  );
}

/**
 * The backend connection in the app header: a small green dot while connected, so the
 * healthy state stays quiet, and a red cross while reconnecting. The words appear on hover and
 * reach screen readers.
 */
export function BackendStatus({
  connected,
  onOpen,
}: {
  connected: boolean;
  onOpen?: (() => void) | undefined;
}) {
  const label = connected ? "Backend connected" : "Reconnecting…";
  return (
    <StatusMark
      className="backend-status"
      label={label}
      open={onOpen && { to: statusDestinations.backend, go: onOpen }}
      data-connected={connected}
    >
      {connected ? (
        <span className="backend-status-dot" aria-hidden="true" />
      ) : (
        <Misuse size={20} aria-hidden="true" focusable="false" />
      )}
    </StatusMark>
  );
}

/** One background service beside the backend dot: a dot while it runs, a glyph once it is down. */
export function ServiceStatus({
  dot,
  onOpen,
}: {
  dot: ServiceDot;
  onOpen?: (() => void) | undefined;
}) {
  return (
    <StatusMark
      className="service-status"
      label={`${dot.label}: ${dot.summary}`}
      open={onOpen && { to: statusDestinations[dot.id], go: onOpen }}
      data-service={dot.id}
      data-state={dot.state}
    >
      {dot.state === "down" ? (
        <Misuse size={16} aria-hidden="true" focusable="false" />
      ) : (
        <span className="service-status-dot" aria-hidden="true" />
      )}
    </StatusMark>
  );
}

const noServices: readonly ServiceDot[] = [];

/** The backend and service marks in the upper-left app header; render again only when one changes. */
const HeaderStatus = memo(function HeaderStatus({
  connected,
  services,
  database,
  onSelect,
  onSettingsSectionSelect,
}: {
  connected: boolean;
  services: readonly ServiceDot[];
  database: string | null;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
}) {
  const opens = (to: (typeof statusDestinations)[keyof typeof statusDestinations]) =>
    statusOpener(to, database, { close: () => {}, onSelect, onSettingsSectionSelect });
  return (
    <div className="product-navigation-status">
      <BackendStatus connected={connected} onOpen={opens(statusDestinations.backend)} />
      {services.map((dot) => (
        <ServiceStatus key={dot.id} dot={dot} onOpen={opens(statusDestinations[dot.id])} />
      ))}
    </div>
  );
});

/** The Relay icon's click: Relay's chat in the Primary Sidebar, or the Chats page without one. */
export const showRelay =
  (ask: { onShow(): void } | undefined, onSelect: (id: "chat") => void) => (): void => {
    if (ask) ask.onShow();
    else onSelect("chat");
  };

export function PageTabBar({
  worktreeCount,
  projectCount,
  readMetrics,
  alerts,
  commands,
  ask,
  workspace,
  theme,
  onThemeChange,
  tabs,
  settingsSection,
  onSelect,
  onSettingsSectionSelect,
  sidebarView = "chats",
  onSidebarViewSelect,
  database,
  canGoBack = false,
  canGoForward = false,
  onBack = () => {},
  onForward = () => {},
  sidebar,
  sidecar,
  connected,
  services = noServices,
}: {
  readMetrics?: ApplicationClient["headerMetrics"];
  projectCount?: number | undefined;
  worktreeCount?: number | null | undefined;
  alerts?: HeaderAlertsProps | undefined;
  commands?(): void;
  /** Ask: the Relay icon shows Relay's chat in the Primary Sidebar (`onShow`), as Mod+K does. */
  ask?: { onShow(): void } | undefined;
  workspace?(close: () => void): import("react").ReactNode;
  theme: Theme;
  onThemeChange(theme: Theme): void;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onBack?(): void;
  onForward?(): void;
  tabs: PageTabs;
  settingsSection: SettingsSectionId | null;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
  /** Which view the Primary Sidebar shows, switched from the Activity Bar. */
  sidebarView?: PrimarySidebarViewId | undefined;
  onSidebarViewSelect?: ((view: PrimarySidebarViewId) => void) | undefined;
  database: string | null;
  /**
   * The left sidebar (the Primary Sidebar): whether the person hid it, and the header button that
   * hides and shows it. Only that button closes it.
   */
  sidebar?: { hidden: boolean; shown?: boolean | undefined; onToggle(): void } | undefined;
  /**
   * The right Chat Sidecar: whether it is open (default true), whether an active chat currently
   * supports it, and the header panel icon toggle in `.product-utilities`.
   */
  sidecar?: { open: boolean; available: boolean; onToggle(): void } | undefined;
  /** Backend connection state for the upper-left status dots; omitted until known. */
  connected?: boolean | undefined;
  /** Background service status dots shown beside the backend dot. */
  services?: readonly ServiceDot[] | undefined;
}) {
  const keymap = useKeymap();
  const [utilities, setUtilities] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertTriggerRef = useRef<HTMLButtonElement>(null);
  const alertPanelId = "header-alerts-panel";
  // A page Settings lists, such as Providers, marks the Settings icon without being its page.
  const settingsMark =
    shownRow(tabs, settingsSection) !== "settings"
      ? undefined
      : tabs.active === "settings" && settingsSection === null
        ? "page"
        : "true";
  const titleBar = useWindowControlsOverlay();
  const activeView = shownSidebarView(sidebarView, database);
  return (
    <>
      <Header
        aria-label="Code60"
        className={titleBar ? "product-header product-header--title-bar" : "product-header"}
      >
        <SkipToContent
          href={`#panel-${tabs.active}`}
          onClick={(event) => {
            event.preventDefault();
            document.getElementById(`panel-${tabs.active}`)?.focus();
          }}
        />
        {/* In the desktop app the header is the title bar, which carries no product name. */}
        {!titleBar && (
          <HeaderName
            prefix=""
            href="#panel-home"
            onClick={(event) => {
              event.preventDefault();
              onSelect(startPage(database));
            }}
          >
            <span className="wordmark">Code60</span>
          </HeaderName>
        )}
        <HistoryControls
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onBack={onBack}
          onForward={onForward}
        >
          {sidebar && (
            <AppButton
              id={NAVIGATION_DOCK_BUTTON_ID}
              type="button"
              className="icon-button"
              aria-label={sidebar.hidden ? "Show sidebar" : "Hide sidebar"}
              title={shortcutTitle(
                keymap,
                sidebar.hidden ? "Show sidebar" : "Hide sidebar",
                "navigation.toggle",
              )}
              aria-expanded={!sidebar.hidden}
              aria-controls={SIDEBAR_ID}
              aria-keyshortcuts={shortcutAria(keymap, "navigation.toggle")}
              onClick={sidebar.onToggle}
            >
              <Icon name={sidebar.hidden ? "left-panel--open" : "left-panel--close"} />
            </AppButton>
          )}
        </HistoryControls>
        {connected !== undefined && (
          <HeaderStatus
            connected={connected}
            services={services}
            database={database}
            onSelect={onSelect}
            onSettingsSectionSelect={onSettingsSectionSelect}
          />
        )}
        <HeaderReadings read={readMetrics} projects={projectCount} worktrees={worktreeCount} />
        <div className="product-utilities">
          {sidecar && (
            <Button
              id="header-sidecar-toggle"
              size="md"
              kind="ghost"
              disabled={!sidecar.available}
              onClick={sidecar.onToggle}
              aria-expanded={sidecar.available ? sidecar.open : false}
              aria-controls="chat-sidecar"
              title={
                sidecar.available
                  ? sidecar.open
                    ? "Hide chat sidecar"
                    : "Show chat sidecar"
                  : "Open a chat to use the chat sidecar"
              }
              aria-label={
                sidecar.open && sidecar.available ? "Hide chat sidecar" : "Show chat sidecar"
              }
            >
              <Icon
                name={sidecar.open && sidecar.available ? "side-panel--close" : "side-panel--open"}
              />
            </Button>
          )}
          <Button
            size="md"
            kind="ghost"
            onClick={commands}
            aria-haspopup="dialog"
            aria-keyshortcuts={shortcutAria(keymap, "palette.open")}
            title={shortcutTitle(keymap, "Commands", "palette.open")}
            aria-label="Commands"
          >
            <Icon name="terminal" className="commands-icon" />
          </Button>
          {alerts && (
            <AlertBellButton
              triggerRef={alertTriggerRef}
              unreadCount={alerts.unreadCount}
              open={alertsOpen}
              panelId={alertPanelId}
              onToggle={() => setAlertsOpen((current) => !current)}
            />
          )}
        </div>
      </Header>
      {alerts && alertsOpen && (
        <AlertPopover
          panelId={alertPanelId}
          triggerRef={alertTriggerRef}
          alerts={alerts}
          onClose={() => setAlertsOpen(false)}
        />
      )}
      <nav id="activity-bar" className="product-activity-bar" aria-label="Activity bar">
        <div className="product-activity-bar-top">
          <Button
            size="md"
            kind="ghost"
            className="activity-bar-button activity-bar-relay"
            data-activity-item="relay"
            aria-current={
              activeView === "relay" && (sidebar?.shown ?? !sidebar?.hidden) ? "page" : undefined
            }
            onClick={showRelay(ask, onSelect)}
            aria-keyshortcuts={ask ? shortcutAria(keymap, "ask.toggle") : undefined}
            title={ask ? shortcutTitle(keymap, "Relay", "ask.toggle") : "Relay"}
            aria-label={ask ? "Ask" : "Relay"}
          >
            <img src={code60Logo} alt="" aria-hidden="true" className="activity-bar-logo" />
          </Button>
          <Button
            id="activity-chats"
            size="md"
            kind="ghost"
            className="activity-bar-button"
            data-activity-item="chats"
            aria-current={tabs.active === "chat" && activeView === "chats" ? "page" : undefined}
            onClick={() => {
              if (onSidebarViewSelect) onSidebarViewSelect("chats");
              else onSelect("chat");
            }}
            title="Chats"
            aria-label="Chats"
          >
            <Icon name="chat" className="activity-bar-icon" />
          </Button>
          <Button
            id="activity-campaigns"
            size="md"
            kind="ghost"
            className="activity-bar-button"
            data-activity-item="campaigns"
            aria-current={tabs.active === "chat" && activeView === "campaigns" ? "page" : undefined}
            disabled={!database}
            onClick={() => {
              if (onSidebarViewSelect) onSidebarViewSelect("campaigns");
              else onSelect("chat");
            }}
            title="Campaigns"
            aria-label="Campaigns"
          >
            <Icon name="flag" className="activity-bar-icon" />
          </Button>
          <Button
            // Its page takes its name from this button, as the other pages do from their icons.
            id={sidebarPageElementId("projects")}
            size="md"
            kind="ghost"
            className="activity-bar-button"
            data-activity-item="projects"
            aria-current={activeView === "projects" ? "page" : undefined}
            disabled={!pageAvailable("projects", database)}
            onClick={() => {
              // It shows the project list in the sidebar; choosing a project there opens its tab.
              if (onSidebarViewSelect) onSidebarViewSelect("projects");
              else onSelect("projects");
            }}
            title="Projects"
            aria-label="Projects"
          >
            <Icon name="folder" className="activity-bar-icon" />
          </Button>
          <Button
            id={sidebarPageElementId("search")}
            size="md"
            kind="ghost"
            className="activity-bar-button"
            data-activity-item="search"
            // Search is a Primary Sidebar view: it changes only the sidebar and opens no tab.
            aria-current={activeView === "search" ? "page" : undefined}
            disabled={!pageAvailable("search", database)}
            onClick={() => {
              if (onSidebarViewSelect) onSidebarViewSelect("search");
              else onSelect("search");
            }}
            title="Search"
            aria-label="Search"
          >
            <Icon name="search" className="activity-bar-icon" />
          </Button>
        </div>
        <div className="product-activity-bar-bottom">
          <Button
            size="md"
            kind="ghost"
            className="activity-bar-button"
            data-activity-item="workspace"
            aria-haspopup="dialog"
            onClick={() => setUtilities(true)}
            title="Workspace"
            aria-label="Workspace"
          >
            <Icon name="settings--adjust" className="activity-bar-icon" />
          </Button>
          <Button
            id={sidebarPageElementId("settings")}
            size="md"
            kind="ghost"
            className="activity-bar-button"
            data-activity-item="settings"
            aria-current={activeView === "settings" ? "page" : settingsMark}
            onClick={() => {
              // It shows the Settings list in the Primary Sidebar, and leaves the shown tab.
              if (onSidebarViewSelect) onSidebarViewSelect("settings");
              else {
                onSettingsSectionSelect(null);
                onSelect("settings");
              }
            }}
            title="Settings"
            aria-label="Settings"
          >
            <Icon name="settings" className="activity-bar-icon" />
          </Button>
        </div>
      </nav>
      {utilities && (
        <Modal
          passive
          initialFocus=".cds--list-box button, select"
          busy={false}
          title="Workspace"
          onClose={() => setUtilities(false)}
        >
          <div className="product-workspace-actions">
            <CarbonSelect
              labelText="Color theme"
              aria-label="Color theme"
              value={theme}
              onChange={(e) => onThemeChange(e.target.value as Theme)}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </CarbonSelect>
            {workspace?.(() => setUtilities(false))}
          </div>
        </Modal>
      )}
    </>
  );
}

type HistoryDirection = "back" | "forward";

function HistoryControls({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  children,
}: {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack(): void;
  onForward(): void;
  /** Header buttons that sit right after Back and Forward. */
  children?: ReactNode;
}) {
  const keymap = useKeymap();
  const back = useRef<HTMLButtonElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  // The browser drops focus as soon as a button becomes disabled, so remember which one the
  // user pressed and hand focus to its sibling, or to Chat, when it runs out of destinations.
  const pressed = useRef<HistoryDirection | undefined>(undefined);
  useEffect(() => {
    const direction = pressed.current;
    pressed.current = undefined;
    if (!direction) return;
    const [button, enabled, sibling, siblingEnabled] =
      direction === "back"
        ? [back.current, canGoBack, forward.current, canGoForward]
        : [forward.current, canGoForward, back.current, canGoBack];
    const focused = document.activeElement;
    if (enabled || (focused !== button && focused !== document.body && focused !== null)) return;
    (siblingEnabled ? sibling : document.getElementById("activity-chats"))?.focus();
  }, [canGoBack, canGoForward]);
  const press = (direction: HistoryDirection, go: () => void) => () => {
    pressed.current = direction;
    go();
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a toolbar of two buttons, not a form fieldset.
    <div className="sidebar-history" role="group" aria-label="Navigation history">
      <AppButton
        ref={back}
        type="button"
        className="icon-button"
        aria-label="Back"
        aria-keyshortcuts={shortcutAria(keymap, "history.back")}
        disabled={!canGoBack}
        onClick={press("back", onBack)}
      >
        <Icon name="arrow--left" />
      </AppButton>
      <AppButton
        ref={forward}
        type="button"
        className="icon-button"
        aria-label="Forward"
        aria-keyshortcuts={shortcutAria(keymap, "history.forward")}
        disabled={!canGoForward}
        onClick={press("forward", onForward)}
      >
        <Icon name="arrow--right" />
      </AppButton>
      {children}
    </div>
  );
}

/** The header icon marked for the page or Settings section that shows. */
const shownRow = (tabs: PageTabs, section: SettingsSectionId | null) =>
  sidebarRowOf(tabs.active === "settings" ? (section ?? "settings") : tabs.active);
