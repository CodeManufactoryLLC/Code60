import { MultiSelect as CarbonMultiSelect } from "@carbon/react";
import { useId } from "react";

export interface MultiSelectOption {
  id: string;
  label: string;
  /** Short text shown after the label, such as a count. */
  detail?: string;
  /** What a screen reader hears for the entry when the label alone is not enough. */
  name?: string;
}

/** Carbon lists entries alphabetically unless told otherwise; callers own the order. */
const inGivenOrder = <Item,>(items: readonly Item[]) => [...items];
const optionName = (item: MultiSelectOption | null) => item?.name ?? item?.label ?? "";
const optionElement = (item: MultiSelectOption) => (
  <span className="code60-multi-select-option">
    <span>{item.label}</span>
    {item.detail !== undefined && (
      <span className="code60-multi-select-option-detail">{item.detail}</span>
    )}
  </span>
);

/** The words Carbon adds to the control's name before the count when entries are selected. */
const SELECTED_COUNT = "Total items selected:";

/**
 * Carbon owns the menu, its checkboxes, keyboard selection, dismissal and the count tag whose
 * clear button unchecks everything. Callers keep the selection as option ids, which come back in
 * option order however they were checked.
 *
 * The menu is placed by CSS: `autoAlign` stays off, because it attaches Floating UI's size and
 * scroll observers, and a control in a retained hidden view must not measure or re-render itself.
 * Entries exist only while the menu is open.
 *
 * Carbon draws its count tag, and adds the count to the control's name, only when an entry is
 * selected. With none selected the adapter shows the count itself: a tag reading 0 that starts
 * where Carbon's starts, inside the trigger, so it is not a control (there is nothing to clear) and
 * not a focus stop, and the same words in the control's name.
 */
export function MultiSelect({
  label,
  options,
  selected,
  disabled = false,
  onChange,
}: {
  /** The control's name, shown in it beside the count of selected entries. */
  label: string;
  options: readonly MultiSelectOption[];
  selected: readonly string[];
  disabled?: boolean;
  onChange(selected: string[]): void;
}) {
  const id = useId();
  // An option with an undefined property is dropped by Carbon, so absent ones are left out.
  const items = options.map(({ id, label, detail, name }) => ({
    id,
    label,
    ...(detail === undefined ? {} : { detail }),
    ...(name === undefined ? {} : { name }),
  }));
  const none = !items.some((item) => selected.includes(item.id));
  return (
    <CarbonMultiSelect<MultiSelectOption>
      id={id}
      titleText={
        none ? (
          <>
            {label}
            <span className="cds--visually-hidden"> {SELECTED_COUNT} 0</span>
          </>
        ) : (
          label
        )
      }
      hideLabel
      label={
        none ? (
          <>
            <span
              className={`cds--tag cds--tag--high-contrast code60-multi-select-none${disabled ? " cds--tag--disabled" : ""}`}
            >
              <span className="cds--tag__label">0</span>
            </span>
            {label}
          </>
        ) : (
          label
        )
      }
      items={items}
      selectedItems={items.filter((item) => selected.includes(item.id))}
      selectionFeedback="fixed"
      sortItems={inGivenOrder}
      itemToString={optionName}
      itemToElement={optionElement}
      disabled={disabled}
      onChange={({ selectedItems }) => {
        const chosen = new Set(selectedItems?.map((item) => item.id));
        onChange(options.filter((option) => chosen.has(option.id)).map((option) => option.id));
      }}
    />
  );
}
