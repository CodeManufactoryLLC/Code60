import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";
import { SIDEBAR_ID } from "./navigation-dock.js";
import { BackendStatus, ServiceStatus, statusDestinations, statusOpener } from "./page-tabs.js";
import type { ServiceDot } from "./service-status.js";
import type { PageId, SettingsSectionId } from "./tabs.js";

/**
 * The element the chat history renders into: the left sidebar beside every page. Null where
 * there is no sidebar, such as a unit test, and the history then renders in place.
 */
export const SidebarSlotContext = createContext<HTMLElement | null>(null);

/**
 * Puts the chat history in the left sidebar. Chats still owns it, so its state, its dialogs and
 * its choices stay with the chat workspace; only where it shows moves.
 */
export function InSidebar({ children }: { children: ReactNode }) {
  const slot = useContext(SidebarSlotContext);
  return slot ? createPortal(children, slot) : children;
}

/**
 * The left sidebar: the chat history, then the backend and service marks and the version at its
 * foot. It is open until the person hides it with the header's panel button, which is the only
 * thing that hides it; a very narrow window shows it over the page instead of beside it.
 */
export function AppSidebar({
  hidden,
  slot,
  connected,
  services,
  appVersion,
  database,
  onSelect,
  onSettingsSectionSelect,
}: {
  hidden: boolean;
  slot(element: HTMLElement | null): void;
  connected: boolean | undefined;
  services: readonly ServiceDot[];
  appVersion: string | undefined;
  database: string | null;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
}) {
  const opens = (to: (typeof statusDestinations)[keyof typeof statusDestinations]) =>
    statusOpener(to, database, { close: () => {}, onSelect, onSettingsSectionSelect });
  return (
    <div id={SIDEBAR_ID} className="app-sidebar" hidden={hidden}>
      <div ref={slot} className="app-sidebar-history" />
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
    </div>
  );
}
