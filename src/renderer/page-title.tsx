import { createContext, isValidElement, type ReactNode, type RefObject, useContext } from "react";
import {
  ContentPageHeader,
  type PageAction,
  type PrimaryPageAction,
} from "./content-page-header.js";
import {
  isSettingsSection,
  type PageId,
  pageDefinitions,
  type SettingsSectionId,
  settingsLabels,
} from "./navigation.js";
import type { NavigationTarget } from "./navigation-tree.js";

export type PageTitleId = PageId | SettingsSectionId | "relay" | "orchestrator" | "worker";
/**
 * The title a page shows when another page holds it as a tab, such as the Factory's Templates and
 * Schedules: the holding page's name stays the title, and the page's own actions stay with it.
 */
export const PageTitleTextContext = createContext<string | undefined>(undefined);
export const PageTitleNavigationContext = createContext<{
  header?: boolean;
  selectionPending?: boolean;
} | null>(null);

export function PageTitle({
  page,
  as: Heading = "h1",
  id,
  className,
  children,
  target,
  breadcrumbs = true,
  actions,
  primaryAction,
  actionBarItems,
  actionsTrigger,
  breadcrumb,
  state,
}: {
  page: PageTitleId;
  as?: "h1" | "h2";
  id?: string | undefined;
  className?: string;
  children?: ReactNode;
  target?: NavigationTarget | undefined;
  breadcrumbs?: boolean;
  actions?: readonly PageAction[] | undefined;
  primaryAction?: PrimaryPageAction | undefined;
  actionBarItems?: ReactNode | undefined;
  actionsTrigger?: RefObject<HTMLButtonElement | null> | undefined;
  /** Where the page sits, above its title, such as a Carbon `Breadcrumb`. */
  breadcrumb?: ReactNode | undefined;
  /** What the page shows stands as, in plain words beside its title. */
  state?: string | undefined;
}) {
  const navigation = useContext(PageTitleNavigationContext);
  const heldTitle = useContext(PageTitleTextContext);
  const label =
    page === "relay"
      ? "Relay"
      : page === "orchestrator"
        ? "Agent"
        : page === "worker"
          ? "Subagent"
          : isSettingsSection(page)
            ? settingsLabels[page]
            : pageDefinitions[page].label;
  if (!breadcrumbs)
    return (
      <Heading id={id} className={className ? `page-title ${className}` : "page-title"}>
        <span className="page-title-text">{heldTitle ?? children ?? label}</span>
      </Heading>
    );
  const currentId = target
    ? `${target.kind}:${target.id}`
    : `${isSettingsSection(page) ? "settings" : "page"}:${page}`;
  const contentLabel = heldTitle
    ? heldTitle
    : typeof children === "string" || typeof children === "number"
      ? String(children)
      : isValidElement<{ children?: ReactNode }>(children) &&
          typeof children.props.children === "string"
        ? children.props.children
        : label;
  return (
    <>
      <ContentPageHeader
        title={contentLabel}
        id={id}
        as={Heading}
        ownerKey={currentId}
        actions={actions}
        primaryAction={primaryAction}
        actionBarItems={actionBarItems}
        triggerRef={actionsTrigger}
        breadcrumb={breadcrumb}
        state={state}
        portal={navigation?.header}
        pending={navigation?.selectionPending}
      />
      <span className="page-breadcrumbs page-title-placeholder" aria-hidden="true" inert />
    </>
  );
}
