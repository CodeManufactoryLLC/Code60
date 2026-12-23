import { Misuse } from "@carbon/icons-react";
import {
  Button,
  Header,
  HeaderMenuButton,
  HeaderName,
  SideNav,
  SideNavItems,
  SkipToContent,
} from "@carbon/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ApplicationClient, HeaderMetrics } from "../bridge/index.js";
import { AlertBellButton, AlertPopover, type HeaderAlertsProps } from "./alert-bell.js";
import type { Theme } from "./appearance.js";
import { ASK_DRAWER_ID } from "./ask-drawer-model.js";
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
import type { NavigationActions } from "./navigation-actions.js";
import { NAVIGATION_DOCK_BUTTON_ID } from "./navigation-dock.js";
import { sidebarPageElementId, sidebarRowOf } from "./navigation-tree.js";
import { primaryItems } from "./page-icons.js";
import type { ServiceDot } from "./service-status.js";
import type { PageId, PageTabs, SettingsSectionId } from "./tabs.js";

const HEADER_REFRESH_MS = 2_000;

export function pollHeaderMetrics(
  read: NonNullable<ApplicationClient["headerMetrics"]>,
  setMetrics: (metrics: HeaderMetrics | null) => void,
) {
  let live = true;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    clearTimeout(timer);
    if (document.hidden || pending) return;
    pending = true;
    const sample = await read().catch(() => null);
    pending = false;
    if (!live || document.hidden) return;
    setMetrics(sample);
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
    [
      "database",
      "Disk space used",
      metrics?.diskUsedPercent == null ? null : `${Math.round(metrics.diskUsedPercent)}%`,
    ],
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

/**
 * Whether the page runs under a window-controls overlay: the desktop app hides the system title
 * bar and draws only the window controls over the header, which then stands in for the title bar.
 */
function useWindowControlsOverlay(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const overlay = (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlay })
      .windowControlsOverlay;
    if (!overlay) return;
    const update = () => setVisible(overlay.visible);
    update();
    overlay.addEventListener("geometrychange", update);
    return () => overlay.removeEventListener("geometrychange", update);
  }, []);
  return visible;
}

/**
 * The backend connection at the foot of the navigation: a small green dot while connected, so
 * the healthy state stays quiet, and a red cross while reconnecting. The words appear on hover
 * and reach screen readers.
 */
const navigationMenuButtonId = "navigation-menu-button";

/**
 * Whether a SideNav toggle is Escape asking the open overlay navigation to close. Focus leaving
 * the navigation also toggles it, but `onSideNavBlur` already closes it then; an Escape that a
 * dialog inside the navigation already handled leaves it open.
 */
export function escapeClosesNavigation(event: unknown, open: boolean | undefined): boolean {
  if (open !== false || typeof event !== "object" || event === null) return false;
  const { type, defaultPrevented } = event as { type?: unknown; defaultPrevented?: unknown };
  return type === "keydown" && defaultPrevented !== true;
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

export function PageTabBar({
  worktreeCount,
  projectCount,
  readMetrics,
  appVersion,
  alerts,
  commands,
  ask,
  workspace,
  connected,
  services = [],
  theme,
  onThemeChange,
  tabs,
  settingsSection,
  onSelect,
  onOpenChat,
  onSettingsSectionSelect,
  navigation,
  database,
  canGoBack = false,
  canGoForward = false,
  onBack = () => {},
  onForward = () => {},
  navigationOpen: controlledNavigationOpen,
  onNavigationOpenChange,
  docked,
}: {
  readMetrics?: ApplicationClient["headerMetrics"];
  projectCount?: number | undefined;
  worktreeCount?: number | null | undefined;
  appVersion?: string | undefined;
  alerts?: HeaderAlertsProps | undefined;
  commands?(): void;
  /** The Ask drawer: whether it is open, and the header button that opens and closes it. */
  ask?: { open: boolean; onToggle(): void } | undefined;
  workspace?(close: () => void): import("react").ReactNode;
  connected?: boolean | undefined;
  /** Background services shown as dots after the backend connection. */
  services?: readonly ServiceDot[] | undefined;
  theme: Theme;
  onThemeChange(theme: Theme): void;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onBack?(): void;
  onForward?(): void;
  tabs: PageTabs;
  settingsSection: SettingsSectionId | null;
  onSelect(id: PageId): void;
  onOpenChat(): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
  navigation: Pick<NavigationActions, "busy">;
  database: string | null;
  /** Lets the app open and close the product navigation, for its keyboard shortcut. */
  navigationOpen?: boolean | undefined;
  onNavigationOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * In a desktop-sized window the navigation is docked beside the page instead of opening over
   * it: the header shows a button that hides and shows it, and no menu button.
   */
  docked?: { hidden: boolean; onToggle(): void } | undefined;
}) {
  const [ownNavigationOpen, setOwnNavigationOpen] = useState(false);
  const navigationOpen = controlledNavigationOpen ?? ownNavigationOpen;
  const setNavigationOpen = onNavigationOpenChange ?? setOwnNavigationOpen;
  const keymap = useKeymap();
  const [utilities, setUtilities] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertTriggerRef = useRef<HTMLButtonElement>(null);
  const alertPanelId = "header-alerts-panel";
  const closeNavigation = () => setNavigationOpen(false);
  // A page Settings lists, such as Providers, marks the Settings icon without being its page.
  const settingsMark =
    shownRow(tabs, settingsSection) !== "settings"
      ? undefined
      : tabs.active === "settings" && settingsSection === null
        ? "page"
        : "true";
  const opens = (to: StatusDestination) =>
    statusOpener(to, database, { close: closeNavigation, onSelect, onSettingsSectionSelect });
  // Closing the overlay hides whatever had focus inside it, so hand focus back to its menu button.
  const dismissNavigation = () => {
    closeNavigation();
    document.getElementById(navigationMenuButtonId)?.focus();
  };
  const titleBar = useWindowControlsOverlay();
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
        {/* A narrow window opens the navigation over the page from the menu button. */}
        {!docked && (
          <HeaderMenuButton
            aria-label={navigationOpen ? "Close product navigation" : "Open product navigation"}
            isActive={navigationOpen}
            isCollapsible
            aria-expanded={navigationOpen}
            aria-controls="navigation-sidebar"
            aria-keyshortcuts={shortcutAria(keymap, "navigation.toggle")}
            id={navigationMenuButtonId}
            onClick={() => setNavigationOpen(!navigationOpen)}
          />
        )}
        {/* In the desktop app the header is the title bar, which carries no product name. */}
        {!titleBar && (
          <HeaderName
            prefix=""
            href="#panel-home"
            onClick={(event) => {
              event.preventDefault();
              closeNavigation();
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
          {docked && (
            <AppButton
              id={NAVIGATION_DOCK_BUTTON_ID}
              type="button"
              className="icon-button"
              aria-label={docked.hidden ? "Show sidebar" : "Hide sidebar"}
              title={shortcutTitle(
                keymap,
                docked.hidden ? "Show sidebar" : "Hide sidebar",
                "navigation.toggle",
              )}
              aria-expanded={!docked.hidden}
              aria-controls="navigation-sidebar"
              aria-keyshortcuts={shortcutAria(keymap, "navigation.toggle")}
              onClick={docked.onToggle}
            >
              <Icon name={docked.hidden ? "left-panel--open" : "left-panel--close"} />
            </AppButton>
          )}
        </HistoryControls>
        <HeaderReadings read={readMetrics} projects={projectCount} worktrees={worktreeCount} />
        <div className="product-utilities">
          <Button
            // Its page takes its name from this button, as the other pages do from their rows.
            id={sidebarPageElementId("search")}
            size="md"
            kind="ghost"
            aria-current={tabs.active === "search" ? "page" : undefined}
            disabled={!pageAvailable("search", database)}
            onClick={() => {
              closeNavigation();
              onSelect("search");
            }}
            title="Search"
            aria-label="Search"
          >
            <Icon name="search" className="commands-icon" />
          </Button>
          {ask && (
            <Button
              size="md"
              kind="ghost"
              onClick={ask.onToggle}
              aria-expanded={ask.open}
              aria-controls={ask.open ? ASK_DRAWER_ID : undefined}
              aria-keyshortcuts={shortcutAria(keymap, "ask.toggle")}
              title={shortcutTitle(keymap, "Ask", "ask.toggle")}
              aria-label="Ask"
            >
              <Icon name="chat" className="commands-icon" />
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
          <Button
            size="md"
            kind="ghost"
            aria-haspopup="dialog"
            onClick={() => setUtilities(true)}
            title="Workspace"
            aria-label="Workspace"
          >
            <Icon name="settings--adjust" className="commands-icon" />
          </Button>
          <Button
            id={sidebarPageElementId("settings")}
            size="md"
            kind="ghost"
            aria-current={settingsMark}
            onClick={() => {
              closeNavigation();
              // It opens the Settings page on its list of destinations.
              onSettingsSectionSelect(null);
              onSelect("settings");
            }}
            title="Settings"
            aria-label="Settings"
          >
            <Icon name="settings" className="commands-icon" />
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
      <SideNav
        id="navigation-sidebar"
        aria-busy={navigation.busy || undefined}
        className="product-navigation"
        aria-label="Product navigation"
        isPersistent={false}
        // Docked, it stays beside the page while the person works: no scrim, and choosing a
        // page, clicking away or Escape leaves it open. Only its header button hides it.
        {...(docked
          ? { expanded: !docked.hidden, isFixedNav: true }
          : {
              expanded: navigationOpen,
              onOverlayClick: closeNavigation,
              onSideNavBlur: closeNavigation,
              onToggle: (event: unknown, open?: boolean) => {
                if (escapeClosesNavigation(event, open)) dismissNavigation();
              },
              onClick: (event: MouseEvent<HTMLElement>) => {
                if ((event.target as HTMLElement).closest('[role="tab"]')) dismissNavigation();
              },
            })}
      >
        <div id="navigation-sidebar-content">
          <PageTabList
            tabs={tabs}
            settingsSection={settingsSection}
            onSelect={onSelect}
            onOpenChat={onOpenChat}
            database={database}
          />
        </div>
        {/* The backend and service marks sit at the foot of the navigation, above the version. */}
        {connected !== undefined && (
          <div className="product-navigation-status">
            <BackendStatus connected={connected} onOpen={opens(statusDestinations.backend)} />
            {services.map((dot) => (
              <ServiceStatus key={dot.id} dot={dot} onOpen={opens(statusDestinations[dot.id])} />
            ))}
          </div>
        )}
        {appVersion && (
          <div className="product-navigation-version" role="note" aria-label="Code60 version">
            {appVersion.startsWith("v") ? appVersion : `v${appVersion}`}
          </div>
        )}
      </SideNav>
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
    (siblingEnabled ? sibling : document.getElementById("tab-chat"))?.focus();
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

// The sidebar names the concept; the page heading keeps the entity name.
const sidebarLabels: { readonly [item: string]: string } = {
  chat: "Chats",
};

type PrimaryItem = (typeof primaryItems)[number];
type SidebarItem = PrimaryItem;

/** The row, or header icon, of the page or Settings section that shows. */
const shownRow = (tabs: PageTabs, section: SettingsSectionId | null) =>
  sidebarRowOf(tabs.active === "settings" ? (section ?? "settings") : tabs.active);

function PageTabList({
  tabs,
  settingsSection,
  onSelect,
  onOpenChat,
  database,
}: {
  tabs: PageTabs;
  settingsSection: SettingsSectionId | null;
  onSelect(id: PageId): void;
  onOpenChat(): void;
  database: string | null;
}) {
  // A page a hub lists, such as Usage on System, selects the hub's row.
  const selectedRow = shownRow(tabs, settingsSection);
  const visible = primaryItems.filter((item) => pageAvailable(item, database));
  function moveTo(item: SidebarItem | undefined) {
    if (!item) return;
    const button = document.getElementById(sidebarPageElementId(item));
    if (button?.getAttribute("aria-selected") !== "true") button?.click();
    button?.focus();
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, id: SidebarItem) {
    const index = visible.indexOf(id);
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % visible.length
        : event.key === "ArrowUp"
          ? (index - 1 + visible.length) % visible.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? visible.length - 1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    moveTo(visible[next]);
  }
  function link(item: SidebarItem) {
    const label = sidebarLabels[item] ?? pageDefinitions[item].label;
    const selected = selectedRow === item;
    return (
      <div className="page-tab" data-nav-active={selected}>
        <AppButton
          type="button"
          role="tab"
          id={sidebarPageElementId(item)}
          aria-controls={`panel-${item}`}
          aria-selected={selected}
          disabled={!pageAvailable(item, database)}
          tabIndex={0}
          onClick={() => {
            if (item === "chat") onOpenChat();
            else onSelect(item);
          }}
          onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => navigate(event, item)}
        >
          <span className="page-tab-label">{label}</span>
        </AppButton>
      </div>
    );
  }
  return (
    <SideNavItems className="page-tabs">
      <li className="cds--side-nav__item product-nav-primary">
        <div role="tablist" aria-label="Primary" aria-orientation="vertical">
          {primaryItems.map((item) => (
            <div key={item} data-sidebar-item={item}>
              {link(item)}
            </div>
          ))}
        </div>
      </li>
    </SideNavItems>
  );
}
