import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { AnchoredMenu } from "../anchored-menu.js";
import { Button } from "../carbon/button.js";
import type { PageAction } from "../content-page-header.js";
import { Icon } from "../icons.js";

/** ArrowDown and ArrowUp open the menu; with Alt they belong to the surrounding control. */
export const opensMenu = (event: { key: string; altKey: boolean }): boolean =>
  (event.key === "ArrowDown" || event.key === "ArrowUp") && !event.altKey;

/** What the anchored menu renders: the groups when given, otherwise the flat items. */
export const menuContent = (
  items: readonly PageAction[] | undefined,
  groups: readonly (readonly PageAction[])[] | undefined,
): { groups: readonly (readonly PageAction[])[] } | { items: readonly PageAction[] } =>
  groups ? { groups } : { items: items ?? [] };

/** Upstream dropdown presentation with Code60's native, anchored menu lifecycle. */
export function DropdownMenu({
  label,
  iconOnly = false,
  active,
  disabled,
  items,
  groups,
  triggerRef,
}: {
  label: string;
  iconOnly?: boolean;
  active: boolean;
  disabled: boolean;
  items?: readonly PageAction[];
  /** Separated item groups; used instead of `items` when given. */
  groups?: readonly (readonly PageAction[])[] | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
}) {
  const id = useId();
  const localTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? localTrigger;
  const [position, setPosition] = useState<{ x: number; y: number; last: boolean }>();
  const expanded = active && !disabled && !!position;
  useEffect(() => {
    if (!active || disabled) setPosition(undefined);
  }, [active, disabled]);
  const open = (last = false) => {
    const button = trigger.current;
    if (!button) return;
    const bounds = button.getBoundingClientRect();
    // The transformed Carbon dialog is the containing block for its portalled menu.
    const dialog = button.closest("dialog.cds--modal-container")?.getBoundingClientRect();
    setPosition({
      x: bounds.right - (dialog?.left ?? 0),
      y: bounds.bottom + 4 - (dialog?.top ?? 0),
      last,
    });
  };
  return (
    <>
      <Button
        ref={trigger}
        {...(iconOnly ? {} : { variant: "quiet" as const })}
        className={iconOnly ? "icon-button" : undefined}
        aria-label={iconOnly ? label : undefined}
        data-tooltip={iconOnly ? "Actions" : undefined}
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        disabled={disabled}
        onClick={() => (expanded ? setPosition(undefined) : open())}
        onKeyDown={(event) => {
          // Alt+Arrow keys belong to the surrounding control, such as a board card's reordering.
          if (!opensMenu(event)) return;
          event.preventDefault();
          open(event.key === "ArrowUp");
        }}
      >
        {!iconOnly && label}
        <Icon name={iconOnly ? "overflow-menu--horizontal" : "chevron--down"} />
      </Button>
      {expanded && position && (
        <AnchoredMenu
          id={id}
          x={position.x}
          y={position.y}
          anchor={trigger.current}
          initialFocus={position.last ? "last" : "first"}
          label={label}
          {...menuContent(items, groups)}
          onClose={() => setPosition(undefined)}
        />
      )}
    </>
  );
}
