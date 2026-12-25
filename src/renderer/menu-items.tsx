import { MenuItem, MenuItemDivider, MenuItemSelectable } from "@carbon/react";
import { type ReactElement, useCallback, useState } from "react";
import { Icon, type IconName } from "./icons.js";

/** Menus portalled outside a native modal are inert. Keep them in the owning dialog. */
export function useDialogMenuTarget() {
  const [target, setTarget] = useState<HTMLDialogElement | null>(null);
  const ref = useCallback((element: HTMLElement | null) => {
    setTarget(element?.closest("dialog") ?? null);
  }, []);
  return { ref, menuProps: target ? { menuTarget: target } : {} };
}

export interface MenuActionItem {
  id?: string | undefined;
  label: string;
  disabled?: boolean | undefined;
  reason?: string | undefined;
  checked?: boolean | undefined;
  icon?: IconName | undefined;
  keys?: string | undefined;
  danger?: boolean | undefined;
  describedBy?: string | undefined;
  /** A submenu, in groups split by dividers; pointing at the item or Right opens it. */
  submenu?: readonly (readonly MenuActionItem[])[] | undefined;
  run(): void;
}

/** Partition non-destructive items ahead of destructive items (UX-1.3.5). */
function partitionMenuItems<T extends Pick<MenuActionItem, "danger">>(
  items: readonly T[],
): { regular: T[]; danger: T[] } {
  const regular: T[] = [];
  const danger: T[] = [];
  for (const item of items) {
    if (item.danger) danger.push(item);
    else regular.push(item);
  }
  return { regular, danger };
}

function renderItem(item: MenuActionItem, onAfterRun?: () => void, keyPrefix = ""): ReactElement {
  const icon = item.icon;
  const props = {
    label: item.label,
    kind: item.danger ? ("danger" as const) : ("default" as const),
    ...(item.keys ? { shortcut: item.keys } : {}),
    ...(icon ? { renderIcon: () => <Icon name={icon} /> } : {}),
    disabled: item.disabled ?? false,
    ...(item.reason ? { title: item.reason, "aria-description": item.reason } : {}),
    ...(item.describedBy ? { "aria-describedby": item.describedBy } : {}),
    onClick: () => {
      if (!item.disabled) {
        onAfterRun?.();
        item.run();
      }
    },
  };
  const key = `${keyPrefix}${item.id ?? item.label}`;
  if (item.submenu)
    return (
      <MenuItem
        key={key}
        label={item.label}
        {...(icon ? { renderIcon: () => <Icon name={icon} /> } : {})}
      >
        {renderGroupedCarbonMenuItems(item.submenu, onAfterRun)}
      </MenuItem>
    );
  return item.checked === undefined ? (
    <MenuItem key={key} {...props} />
  ) : (
    <MenuItemSelectable key={key} {...props} selected={item.checked} />
  );
}

/**
 * Render Carbon Menu items with destructive actions structurally placed at the
 * bottom behind a MenuItemDivider (UX-1.3.5).
 */
export function renderCarbonMenuItems(
  items: readonly MenuActionItem[],
  onAfterRun?: () => void,
): ReactElement[] {
  const { regular, danger } = partitionMenuItems(items);
  const elements: ReactElement[] = regular.map((item) => renderItem(item, onAfterRun));
  if (regular.length > 0 && danger.length > 0) {
    elements.push(<MenuItemDivider key="__danger-divider" />);
  }
  for (const item of danger) elements.push(renderItem(item, onAfterRun));
  return elements;
}

/**
 * Render grouped menu items preserving non-empty group dividers while still
 * keeping all destructive items at the bottom below a MenuItemDivider (UX-1.3.5).
 */
export function renderGroupedCarbonMenuItems(
  groups: readonly (readonly MenuActionItem[])[],
  onAfterRun?: () => void,
): ReactElement[] {
  const regularGroups: MenuActionItem[][] = [];
  const dangerItems: MenuActionItem[] = [];
  for (const group of groups) {
    const regular: MenuActionItem[] = [];
    for (const item of group) {
      if (item.danger) dangerItems.push(item);
      else regular.push(item);
    }
    if (regular.length > 0) regularGroups.push(regular);
  }
  const elements: ReactElement[] = [];
  for (const group of regularGroups) {
    if (elements.length > 0) {
      const dividerKey = group[0]?.id ?? group[0]?.label ?? "group";
      elements.push(<MenuItemDivider key={`__group-divider-${dividerKey}`} />);
    }
    for (const item of group) elements.push(renderItem(item, onAfterRun));
  }
  if (elements.length > 0 && dangerItems.length > 0) {
    elements.push(<MenuItemDivider key="__danger-divider" />);
  }
  for (const item of dangerItems) elements.push(renderItem(item, onAfterRun));
  return elements;
}
