/**
 * Number keys in pickers (plan section 4.5): 1 to 9 choose the matching option, counting the
 * options in the order they are shown. This is widget behavior, not a rebindable shortcut.
 */
export function pickerDigit(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): number | undefined {
  if (event.metaKey || event.ctrlKey || event.altKey) return undefined;
  if (!/^[1-9]$/.test(event.key)) return undefined;
  return Number(event.key) - 1;
}

/** An option's label with its number, for the first nine options. */
export const numberedLabel = (label: string, index: number) =>
  index < 9 ? `${index + 1}  ${label}` : label;

/** Something whose options can be listed, such as an open menu. */
export interface PickerRoot {
  querySelectorAll<E extends Element = Element>(selectors: string): ArrayLike<E> & Iterable<E>;
}

/** Chooses the numbered option of an open menu; false when the key is not a number for it. */
export function chooseByNumber(
  root: PickerRoot | null | undefined,
  event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
): boolean {
  const index = pickerDigit(event);
  if (index === undefined || !root) return false;
  const option = [
    ...root.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])'),
  ][index];
  if (!option) return false;
  option.click();
  return true;
}
