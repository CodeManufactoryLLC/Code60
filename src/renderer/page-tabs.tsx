import { Misuse } from "@carbon/icons-react";
import {
  Button,
  Header,
  HeaderMenuButton,
  HeaderName,
  SideNav,
  SideNavItems,
  SideNavMenu,
  SkipToContent,
} from "@carbon/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AlertBellButton, AlertPopover, type HeaderAlertsProps } from "./alert-bell.js";
import type { Theme } from "./appearance.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { Icon } from "./icons.js";
import { shortcutAria, shortcutLabel, shortcutTitle, useKeymap } from "./keymap.js";
import { Modal } from "./modal.js";
import {
  isSettingsSection,
  pageAvailable,
  pageDefinitions,
  pageHidden,
  settingsIcons,
  settingsLabels,
  startPage,
} from "./navigation.js";
import type { NavigationActions } from "./navigation-actions.js";
import { NavigationIcon } from "./navigation-icons.js";
import { sidebarPageElementId, sidebarRowOf } from "./navigation-tree.js";
import {
  type ChildItem,
  childrenOf,
  type NavigationGroup,
  primaryItems,
  primaryRows,
  sidebarGroups,
  topLevelIcons,
} from "./page-icons.js";
import type { ServiceDot } from "./service-status.js";
import { type PageId, type PageTabs, type SettingsSectionId, shownPage } from "./tabs.js";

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
 * The backend connection at the top center of the header: a small green dot while connected, so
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

/** Where each header dot leads: the page that shows and controls that service. */
export const statusDestinations = {
  backend: "system-manager",
  scheduler: "system-manager",
  memory: "memory",
  heartbeat: "heartbeat",
} as const satisfies Record<"backend" | ServiceDot["id"], PageId | SettingsSectionId>;
type StatusDestination = (typeof statusDestinations)[keyof typeof statusDestinations];

/** The click handler for a status dot, or none while its page is switched off or unavailable. */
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
  const label = connected ? "Backend connected" : "Reconnecting to backend…";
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
  appVersion,
  alerts,
  commands,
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
}: {
  appVersion?: string | undefined;
  alerts?: HeaderAlertsProps | undefined;
  commands?(): void;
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
  const opens = (to: StatusDestination) =>
    statusOpener(to, database, { close: closeNavigation, onSelect, onSettingsSectionSelect });
  // Closing the overlay hides whatever had focus inside it, so hand focus back to its menu button.
  const dismissNavigation = () => {
    closeNavigation();
    document.getElementById(navigationMenuButtonId)?.focus();
  };
  const titleBar = useWindowControlsOverlay();
  // The badge follows the user's keymap, so a rebound or cleared shortcut shows as it is.
  const commandsShortcut = shortcutLabel(keymap, "palette.open");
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
        {/* The navigation is an overlay at every width, so the menu button is always shown. */}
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
        {/* In the desktop app the header is the title bar, which carries no product name. */}
        {!titleBar && (
          <HeaderName
            prefix=""
            href="#panel-home"
            // The badge is inline-block, which would make browsers name the link "Code 60".
            aria-label="Code60"
            onClick={(event) => {
              event.preventDefault();
              closeNavigation();
              onSelect(startPage(database));
            }}
          >
            Code<b className="wordmark-badge">60</b>
          </HeaderName>
        )}
        <HistoryControls
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onBack={onBack}
          onForward={onForward}
        />
        {connected !== undefined && (
          <div className="product-header-center">
            <BackendStatus connected={connected} onOpen={opens(statusDestinations.backend)} />
            {services.map((dot) => (
              <ServiceStatus key={dot.id} dot={dot} onOpen={opens(statusDestinations[dot.id])} />
            ))}
          </div>
        )}
        <div className="product-utilities">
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
            <span className="commands-label">Commands</span>
            {/* aria-label and aria-keyshortcuts name the button; the badge is for sighted users. */}
            {commandsShortcut && <kbd className="commands-kbd">{commandsShortcut}</kbd>}
          </Button>
          <Button size="md" kind="ghost" aria-haspopup="dialog" onClick={() => setUtilities(true)}>
            Workspace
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
        expanded={navigationOpen}
        isPersistent={false}
        onOverlayClick={closeNavigation}
        onSideNavBlur={closeNavigation}
        onToggle={(event: unknown, open?: boolean) => {
          if (escapeClosesNavigation(event, open)) dismissNavigation();
        }}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('[role="tab"]')) dismissNavigation();
        }}
      >
        <div id="navigation-sidebar-content">
          <PageTabList
            tabs={tabs}
            settingsSection={settingsSection}
            onSelect={onSelect}
            onOpenChat={onOpenChat}
            onSettingsSectionSelect={onSettingsSectionSelect}
            database={database}
          />
        </div>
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
}: {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack(): void;
  onForward(): void;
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
    </div>
  );
}

// The sidebar names the concept; the page heading keeps the entity name.
const sidebarLabels: { readonly [item: string]: string } = {
  chat: "Chats",
  "custom-agents": "Assistants",
};

type PrimaryItem = (typeof primaryItems)[number];
type GroupItem = (typeof sidebarGroups)[NavigationGroup][number];
type SidebarItem = PrimaryItem | ChildItem | GroupItem;
const groupNames = Object.keys(sidebarGroups) as NavigationGroup[];
/** The primary row a child row sits under, for Left Arrow. */
const parentRow = (item: SidebarItem): PrimaryItem | undefined =>
  primaryItems.find((primary) => (childrenOf(primary) as readonly string[]).includes(item));

function NavigationSection({
  title,
  destination,
  children,
}: {
  title: NavigationGroup;
  destination: string | undefined;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // Carbon owns disclosure state. Reveal an externally selected route through
  // its toggle, preserving any other open menus.
  useLayoutEffect(() => {
    if (destination && button.current?.getAttribute("aria-expanded") === "false")
      button.current.click();
  }, [destination]);
  return (
    <SideNavMenu
      id={`nav-group-${title.replaceAll(" ", "-")}`}
      title={title}
      ref={button}
      defaultExpanded={Boolean(destination)}
      isActive={Boolean(destination)}
      renderIcon={() => <Icon className="carbon-icon page-tab-icon" name={topLevelIcons[title]} />}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        // An open group takes Escape to close itself; Escape on a closed one closes the navigation.
        if (button.current?.getAttribute("aria-expanded") === "true") event.stopPropagation();
        button.current?.focus();
      }}
    >
      <li
        className="product-nav-destinations"
        onKeyDown={(event) => {
          // Portal events bubble through React. Let a sidebar dialog handle its
          // own Escape without also closing the menu behind it.
          if (event.key === "Escape" && !event.currentTarget.contains(event.target as Node))
            event.stopPropagation();
        }}
      >
        {children}
      </li>
    </SideNavMenu>
  );
}

function PageTabList({
  tabs,
  settingsSection,
  onSelect,
  onOpenChat,
  onSettingsSectionSelect,
  database,
}: {
  tabs: PageTabs;
  settingsSection: SettingsSectionId | null;
  onSelect(id: PageId): void;
  onOpenChat(): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
  database: string | null;
}) {
  const shownId = shownPage(tabs);
  // A tab page, such as Workflows, selects the row of the page it is a tab of.
  const activeItem = tabs.active === "settings" ? settingsSection : tabs.active;
  // A page a hub lists, such as Usage on System, selects the hub's row.
  const selectedRow = activeItem && sidebarRowOf(activeItem);
  const destinationFor = (group: NavigationGroup) =>
    sidebarGroups[group].some((item) => item === activeItem)
      ? JSON.stringify([activeItem, shownId])
      : undefined;
  // A switched-off plugin's page leaves the sidebar entirely (Settings → Plugins).
  const shown = (item: SidebarItem) => isSettingsSection(item) || !pageHidden(item);
  const visible = [
    ...primaryRows,
    ...groupNames.flatMap<GroupItem>((group) => [...sidebarGroups[group]]),
  ].filter((item) => isSettingsSection(item) || pageAvailable(item, database));
  function moveTo(item: SidebarItem | undefined) {
    if (!item) return;
    const row = document.querySelector(`[data-sidebar-item="${item}"]`);
    const toggle = row?.closest("li[id^=nav-group-]")?.firstElementChild;
    if (toggle instanceof HTMLButtonElement && toggle.getAttribute("aria-expanded") === "false") {
      toggle.focus();
      return;
    }
    const button = row?.querySelector<HTMLButtonElement>('button[role="tab"]');
    if (button?.getAttribute("aria-selected") !== "true") button?.click();
    button?.focus();
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, id: SidebarItem) {
    if (event.key === "ArrowLeft") {
      // A child row returns to its primary row; other top-level rows have nothing to return to.
      const parent = parentRow(id);
      if (parent) {
        event.preventDefault();
        document.getElementById(sidebarPageElementId(parent))?.focus();
        return;
      }
      const toggle = event.currentTarget
        .closest("li[id^=nav-group-]")
        ?.querySelector<HTMLButtonElement>(":scope > button");
      if (!toggle) return;
      event.preventDefault();
      toggle.focus();
      return;
    }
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
    const setting = isSettingsSection(item);
    const label =
      sidebarLabels[item] ?? (setting ? settingsLabels[item] : pageDefinitions[item].label);
    const selected = selectedRow === item;
    const icon = setting ? settingsIcons[item] : pageDefinitions[item].icon;
    return (
      <div className="page-tab" data-nav-active={selected}>
        <AppButton
          type="button"
          role="tab"
          id={setting ? `tab-settings-${item}` : sidebarPageElementId(item)}
          aria-controls={setting ? `panel-settings-${item}` : `panel-${item}`}
          aria-selected={selected}
          disabled={!setting && !pageAvailable(item, database)}
          tabIndex={0}
          onClick={() => {
            if (item === "chat") onOpenChat();
            else if (isSettingsSection(item)) {
              onSettingsSectionSelect(item);
              onSelect("settings");
            } else onSelect(item);
          }}
          onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => navigate(event, item)}
        >
          {icon && item !== "chat" && <NavigationIcon name={icon} />}
          {item in topLevelIcons && (
            <Icon
              className="carbon-icon page-tab-icon"
              name={topLevelIcons[item as keyof typeof topLevelIcons]}
            />
          )}
          <span className="page-tab-label">{label}</span>
        </AppButton>
      </div>
    );
  }
  return (
    <SideNavItems className="page-tabs">
      <li className="cds--side-nav__item product-nav-primary">
        <div role="tablist" aria-label="Primary" aria-orientation="vertical">
          {primaryRows.filter(shown).map((item) => (
            <div
              key={item}
              data-sidebar-item={item}
              data-sidebar-child={parentRow(item) !== undefined || undefined}
            >
              {link(item)}
            </div>
          ))}
        </div>
      </li>
      {groupNames.map((group) => (
        <NavigationSection key={group} title={group} destination={destinationFor(group)}>
          <div role="tablist" aria-label={group} aria-orientation="vertical">
            {sidebarGroups[group].filter(shown).map((item) => (
              <div key={item} data-sidebar-item={item}>
                {link(item)}
              </div>
            ))}
          </div>
        </NavigationSection>
      ))}
    </SideNavItems>
  );
}
