import { Button as CarbonButton, FeatureFlags, MenuButton, OverflowMenu } from "@carbon/react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { IconName } from "./icons.js";
import { renderCarbonMenuItems, useDialogMenuTarget } from "./menu-items.js";

export interface PageAction {
  id: string;
  label: string;
  icon?: IconName;
  disabled?: boolean | undefined;
  reason?: string | undefined;
  danger?: boolean | undefined;
  checked?: boolean;
  describedBy?: string;
  run(): void;
}

export interface PrimaryPageAction {
  /** Other ways to complete the same action, grouped under its split button. */
  alternatives?: { label: string; items: readonly PageAction[] } | undefined;
  id?: string | undefined;
  label: string;
  icon?: IconName | undefined;
  disabled?: boolean | undefined;
  reason?: string | undefined;
  run(): void;
}

interface HeaderOwner {
  target: HTMLElement | null;
  disabled: boolean;
}
const emptyOwner: HeaderOwner = { target: null, disabled: false };

function headerOwner(element: HTMLElement): HeaderOwner {
  if (element.parentElement?.closest('[hidden], [inert]:not([data-navigation-pending="true"])'))
    return emptyOwner;
  const card = element.closest(".chat-conversations, .page-panel");
  return {
    target: card?.querySelector<HTMLElement>(":scope > .content-page-header-slot") ?? null,
    disabled: !!element.closest("fieldset:disabled"),
  };
}

/** Retained views publish only into their own card and release it before paint. */
export function observeContentHeader(element: HTMLElement, publish: (owner: HeaderOwner) => void) {
  let disposed = false;
  const update = () => {
    if (!disposed) publish(headerOwner(element));
  };
  const observer = new MutationObserver(update);
  for (let parent = element.parentElement; parent; parent = parent.parentElement)
    observer.observe(parent, {
      attributes: true,
      attributeFilter: ["hidden", "inert", "disabled"],
    });
  update();
  return () => {
    disposed = true;
    observer.disconnect();
  };
}

function useContentHeader(source: RefObject<HTMLElement | null>, enabled: boolean) {
  const [owner, setOwner] = useState(emptyOwner);
  const publish = useCallback(
    (next: HeaderOwner) =>
      setOwner((previous) =>
        previous.target === next.target && previous.disabled === next.disabled ? previous : next,
      ),
    [],
  );
  useLayoutEffect(() => {
    if (!enabled || !source.current) {
      publish(emptyOwner);
      return;
    }
    return observeContentHeader(source.current, publish);
  }, [source, enabled, publish]);
  useLayoutEffect(() => {
    publish(enabled && source.current ? headerOwner(source.current) : emptyOwner);
  });
  return owner;
}

export function ContentHeaderSlot({ fallback }: { fallback?: string }) {
  return (
    <div className="content-page-header-slot">
      {fallback && (
        <header className="content-page-heading content-page-header-fallback">
          <h1 className="content-page-title">
            <span className="page-title-text">{fallback}</span>
          </h1>
        </header>
      )}
    </div>
  );
}

function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 42rem)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 42rem)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

export function ContentPageHeader({
  title,
  titleIcon,
  id,
  as: Heading = "h2",
  ownerKey,
  actions = [],
  actionsBesideTitle = false,
  primaryAction,
  actionBarItems,
  triggerRef: _triggerRef,
  breadcrumb,
  state,
  portal,
  pending = false,
}: {
  title: string;
  titleIcon?: ReactNode;
  id?: string | undefined;
  as?: "h1" | "h2";
  ownerKey: string;
  actions?: readonly PageAction[] | undefined;
  /** Puts the Actions menu right after the title instead of at the far end. */
  actionsBesideTitle?: boolean | undefined;
  primaryAction?: PrimaryPageAction | undefined;
  actionBarItems?: ReactNode | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  /** Above the title, on its own row. */
  breadcrumb?: ReactNode | undefined;
  /** Plain words beside the title, such as where the shown item stands. */
  state?: ReactNode;
  portal: boolean | undefined;
  pending?: boolean | undefined;
}) {
  const source = useRef<HTMLSpanElement>(null);
  const owner = useContentHeader(source, portal === true);
  const narrow = useNarrowViewport();
  const { ref, menuProps } = useDialogMenuTarget();
  const alternatives = primaryAction?.alternatives;
  const collapsePrimary =
    narrow && Boolean(primaryAction) && (actions.length > 0 || !!alternatives);
  const compactAlternatives = collapsePrimary && !actions.length ? alternatives : undefined;
  const primaryDisabled = pending || owner.disabled || Boolean(primaryAction?.disabled);
  const related =
    alternatives?.items.map((item) => ({
      ...item,
      disabled: primaryDisabled || item.disabled,
    })) ?? [];
  const menuActions: PageAction[] = [
    ...(collapsePrimary && primaryAction
      ? [
          {
            id: primaryAction.id ?? `${ownerKey}-primary`,
            label: primaryAction.label,
            ...(primaryAction.icon ? { icon: primaryAction.icon } : {}),
            disabled: owner.disabled || primaryAction.disabled,
            reason: owner.disabled ? "Connect to a database first" : primaryAction.reason,
            run: primaryAction.run,
          },
        ]
      : []),
    ...(collapsePrimary ? related : []),
    ...actions.map((action) => ({
      ...action,
      disabled: owner.disabled || action.disabled,
      reason: owner.disabled ? "Connect to a database first" : action.reason,
    })),
  ];
  const besideTitle = actionsBesideTitle && menuActions.length > 0;
  const showHeaderControls =
    Boolean(actionBarItems) ||
    (menuActions.length > 0 && !besideTitle) ||
    (Boolean(primaryAction) && !collapsePrimary);
  const StateElement = typeof state === "string" ? "p" : "div";
  const heading = (
    <Heading id={id} className="content-page-title">
      {titleIcon}
      <span className="page-title-text">{title}</span>
    </Heading>
  );
  const actionsLabel = compactAlternatives?.label ?? "Actions";
  const actionsMenu =
    menuActions.length > 0 &&
    (besideTitle ? (
      <FeatureFlags flags={{ "enable-v12-overflowmenu": true }}>
        <OverflowMenu
          {...menuProps}
          key={ownerKey}
          label={actionsLabel}
          size="sm"
          menuAlignment="bottom-start"
          tooltipAlignment="bottom"
          disabled={compactAlternatives ? primaryDisabled : pending}
        >
          {renderCarbonMenuItems(menuActions)}
        </OverflowMenu>
      </FeatureFlags>
    ) : (
      <MenuButton
        {...menuProps}
        key={ownerKey}
        label={actionsLabel}
        kind={compactAlternatives ? "primary" : "ghost"}
        size="md"
        menuAlignment="bottom-end"
        disabled={compactAlternatives ? primaryDisabled : pending}
      >
        {renderCarbonMenuItems(menuActions)}
      </MenuButton>
    ));
  const content = (
    <header ref={ref} className="content-page-heading" inert={pending || undefined}>
      {breadcrumb && <div className="content-page-breadcrumb">{breadcrumb}</div>}
      {state || besideTitle ? (
        <div className="content-page-title-group" data-with-actions={besideTitle ? "" : undefined}>
          {heading}
          {state && <StateElement className="content-page-state">{state}</StateElement>}
          {besideTitle && actionsMenu}
        </div>
      ) : (
        heading
      )}
      {showHeaderControls && (
        <div className="content-page-header-actions">
          {actionBarItems && <div className="content-page-action-bar">{actionBarItems}</div>}
          {!besideTitle && actionsMenu}
          {primaryAction && !collapsePrimary && (
            <div className="page-primary-action">
              <CarbonButton
                ref={_triggerRef}
                type="button"
                kind="primary"
                size="md"
                disabled={primaryDisabled}
                title={owner.disabled ? "Connect to a database first" : primaryAction.reason}
                onClick={primaryAction.run}
              >
                {primaryAction.label}
              </CarbonButton>
              {alternatives && (
                <MenuButton
                  {...menuProps}
                  key={primaryAction.id}
                  label={alternatives.label}
                  title={alternatives.label}
                  kind="primary"
                  size="md"
                  menuAlignment="bottom-end"
                  disabled={primaryDisabled}
                >
                  {renderCarbonMenuItems(related)}
                </MenuButton>
              )}
            </div>
          )}
        </div>
      )}
    </header>
  );
  return (
    <>
      <span ref={source} hidden aria-hidden="true" />
      {portal === undefined ? content : owner.target ? createPortal(content, owner.target) : null}
    </>
  );
}
