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
import { shortcutAria, shortcutTitle, useKeymap } from "./keymap.js";
import { Modal } from "./modal.js";
import {
  isSettingsSection,
  pageAvailable,
  pageDefinitions,
  pageHidden,
  settingsIcons,
  settingsLabels,
} from "./navigation.js";
import type { NavigationActions } from "./navigation-actions.js";
import { NavigationIcon } from "./navigation-icons.js";
import { sidebarPageElementId } from "./navigation-tree.js";
import { type NavigationGroup, primaryItems, sidebarGroups, topLevelIcons } from "./page-icons.js";
import type { PageId, PageTabs, SettingsSectionId } from "./tabs.js";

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

export function BackendStatus({ connected }: { connected: boolean }) {
  const label = connected ? "Backend connected" : "Reconnecting to backend…";
  return (
    <span role="status" className="backend-status" data-connected={connected} data-tooltip={label}>
      {connected ? (
        <span className="backend-status-dot" aria-hidden="true" />
      ) : (
        <Misuse size={20} aria-hidden="true" focusable="false" />
      )}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * The header's Search action. It is aria-disabled rather than disabled, so the tooltip can still
 * say why Search is unavailable, and it marks itself current while the Search page is showing.
 */
export function HeaderSearchButton({
  available,
  current,
  closeNavigation,
  onSelect,
}: {
  available: boolean;
  current: boolean;
  closeNavigation(): void;
  onSelect(id: PageId): void;
}) {
  return (
    <Button
      size="md"
      kind="ghost"
      className="header-icon-action"
      aria-label="Search"
      data-tooltip={available ? "Search" : "Search (Connect to a database first)"}
      aria-disabled={!available || undefined}
      aria-current={current ? "page" : undefined}
      onClick={() => {
        if (!available) return;
        closeNavigation();
        onSelect("search");
      }}
    >
      <Icon name="search" />
    </Button>
  );
}

export function PageTabBar({
  appVersion,
  alerts,
  commands,
  workspace,
  connected,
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
  // Closing the overlay hides whatever had focus inside it, so hand focus back to its menu button.
  const dismissNavigation = () => {
    closeNavigation();
    document.getElementById(navigationMenuButtonId)?.focus();
  };
  const titleBar = useWindowControlsOverlay();
  const searchAvailable = pageAvailable("search", database);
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
              onSelect("home");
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
            <BackendStatus connected={connected} />
          </div>
        )}
        <div className="product-utilities">
          <HeaderSearchButton
            available={searchAvailable}
            current={tabs.active === "search"}
            closeNavigation={closeNavigation}
            onSelect={onSelect}
          />
          <Button
            size="md"
            kind="ghost"
            className="header-icon-action"
            onClick={commands}
            aria-haspopup="dialog"
            aria-keyshortcuts={shortcutAria(keymap, "palette.open")}
            data-tooltip={shortcutTitle(keymap, "Commands", "palette.open")}
            aria-label="Commands"
          >
            <Icon name="terminal" />
          </Button>
          <Button
            size="md"
            kind="ghost"
            className="header-icon-action"
            aria-haspopup="dialog"
            data-tooltip="Workspace"
            aria-label="Workspace"
            onClick={() => setUtilities(true)}
          >
            <Icon name="settings--adjust" />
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
const sidebarLabels: { readonly [item: string]: string } = { "custom-agents": "Assistants" };

type GroupItem = (typeof sidebarGroups)[NavigationGroup][number];
type SidebarItem = (typeof primaryItems)[number] | GroupItem;
const groupNames = Object.keys(sidebarGroups) as NavigationGroup[];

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
  const activeItem = tabs.active === "settings" ? settingsSection : tabs.active;
  const destinationFor = (group: NavigationGroup) =>
    sidebarGroups[group].some((item) => item === activeItem)
      ? JSON.stringify([activeItem, tabs.active])
      : undefined;
  // A switched-off plugin's page leaves the sidebar entirely (Settings → Plugins).
  const shown = (item: SidebarItem) => isSettingsSection(item) || !pageHidden(item);
  const visible = [
    ...primaryItems,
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
      // Top-level rows have no group heading to return to.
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
    const selected = activeItem === item;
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
          {primaryItems.filter(shown).map((item) => (
            <div key={item} data-sidebar-item={item}>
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
