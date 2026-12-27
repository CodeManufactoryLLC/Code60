import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

// Carbon's own control renders in the first tests; the last ones capture the props it is given.
const carbon = vi.hoisted(() => ({ capture: undefined as ((props: unknown) => void) | undefined }));
vi.mock("@carbon/react", async (original) => {
  const actual = await original<typeof import("@carbon/react")>();
  return {
    ...actual,
    MultiSelect: (props: Record<string, unknown>) => {
      if (!carbon.capture) return createElement(actual.MultiSelect, props as never);
      carbon.capture(props);
      return null;
    },
  };
});
const { MultiSelect } = await import("./multi-select.js");

afterEach(() => {
  carbon.capture = undefined;
});

const options = [
  { id: "a", label: "Apples", detail: "3", name: "Apples, 3 results" },
  { id: "c", label: "Cherries" },
  { id: "b", label: "Bananas", detail: "0" },
];

it("renders one closed, named combobox with the count of selected entries and no entries", () => {
  const html = renderToStaticMarkup(
    <MultiSelect label="Fruit" options={options} selected={["b", "a"]} onChange={() => {}} />,
  );
  const trigger = html.match(/<button[^>]*role="combobox"[^>]*>/)?.[0] ?? "";
  expect(html.match(/role="combobox"/g)).toHaveLength(1);
  expect(trigger).toContain('aria-expanded="false"');
  expect(trigger).toContain('aria-haspopup="listbox"');
  expect(trigger).not.toContain("disabled");
  // The visually hidden title names the control; the same text shows in it beside the count.
  const labelId = trigger.match(/aria-labelledby="([^"]+)"/)?.[1];
  expect(html).toMatch(
    new RegExp(`<label[^>]*class="[^"]*cds--visually-hidden[^"]*"[^>]*id="${labelId}"[^>]*>Fruit`),
  );
  expect(html).toMatch(/class="cds--list-box__label"[^>]*>Fruit</);
  expect(html).toMatch(/class="cds--tag__label" title="2">2</);
  expect(html).toContain('aria-label="Clear selected items"');
  // The menu exists for the combobox to control, and holds entries only while open.
  expect(html).toMatch(/<ul[^>]*role="listbox"[^>]*><\/ul>/);
  expect(html).not.toContain('role="option"');
  // Placed by CSS, not by Floating UI: nothing observes the control's size.
  expect(html).not.toContain("cds--autoalign");
});

it("shows the count 0 with nothing selected, as a tag that is not a control", () => {
  const html = renderToStaticMarkup(
    <MultiSelect label="Fruit" options={options} selected={[]} onChange={() => {}} />,
  );
  // One count, reading 0, inside the trigger before the control's label.
  expect(html.match(/cds--tag__label/g)).toHaveLength(1);
  expect(html).toMatch(
    /<button[^>]*role="combobox"[^>]*><span[^>]*class="cds--list-box__label"[^>]*><span class="cds--tag cds--tag--high-contrast code60-multi-select-none"><span class="cds--tag__label">0<\/span><\/span>Fruit<\/span>/,
  );
  // Nothing to clear, and nothing to focus but the trigger.
  expect(html).not.toContain("Clear selected item");
  expect(html).not.toContain("cds--tag__close-icon");
  expect(html.match(/<button|role="button"|tabindex="0"/g)).toHaveLength(2);
  expect(html.match(/role="combobox"/g)).toHaveLength(1);
  // The name starts with the label and says that none are selected, as Carbon does for a count.
  const labelId = html.match(/<button[^>]*aria-labelledby="([^"]+)"/)?.[1];
  expect(html).toMatch(
    new RegExp(
      `<label[^>]*id="${labelId}"[^>]*>Fruit<span class="cds--visually-hidden"> Total items selected: 0</span></label>`,
    ),
  );
  // A selection that names no listed entry is also none.
  expect(
    renderToStaticMarkup(
      <MultiSelect label="Fruit" options={options} selected={["z"]} onChange={() => {}} />,
    ),
  ).toBe(html);
});

it("draws Carbon's own count, and no 0, with an entry selected", () => {
  const html = renderToStaticMarkup(
    <MultiSelect label="Fruit" options={options} selected={["c"]} onChange={() => {}} />,
  );
  expect(html).toMatch(/class="cds--tag__label" title="1">1</);
  expect(html.match(/cds--tag__label/g)).toHaveLength(1);
  expect(html).not.toContain("code60-multi-select-none");
  expect(html).toContain("Total items selected:  1");
});

it("disables the trigger and dims the 0 with nothing selected", () => {
  const html = renderToStaticMarkup(
    <MultiSelect label="Fruit" options={options} selected={[]} disabled onChange={() => {}} />,
  );
  expect(html).toContain(
    'class="cds--tag cds--tag--high-contrast code60-multi-select-none cds--tag--disabled"',
  );
  expect(html).toMatch(/<button(?=[^>]*role="combobox")(?=[^>]*disabled="")[^>]*>/);
  expect(html).toContain("cds--list-box--disabled");
});

type Item = (typeof options)[number];
interface Captured {
  items: Item[];
  selectedItems: Item[];
  selectionFeedback: string;
  autoAlign?: boolean;
  sortItems(items: Item[]): Item[];
  itemToString(item: Item | null): string;
  itemToElement(item: Item): ReactElement;
  onChange(change: { selectedItems: Item[] | null }): void;
}
function captured(selected: string[], onChange: (ids: string[]) => void = () => {}) {
  let props: Captured | undefined;
  carbon.capture = (value) => {
    props = value as Captured;
  };
  renderToStaticMarkup(
    <MultiSelect label="Fruit" options={options} selected={selected} onChange={onChange} />,
  );
  if (!props) throw new Error("not rendered");
  return props;
}

it("keeps the caller's order of entries and returns the selection in that order", () => {
  const onChange = vi.fn();
  const props = captured(["b", "a"], onChange);
  expect(props.selectionFeedback).toBe("fixed");
  expect(props.autoAlign).toBeUndefined();
  // Not Carbon's alphabetical order, and never selected entries first.
  expect(props.sortItems(props.items).map((item) => item.id)).toEqual(["a", "c", "b"]);
  expect(props.selectedItems.map((item) => item.id)).toEqual(["a", "b"]);
  // Carbon matches selected entries to listed ones by value, and drops undefined properties.
  expect(props.items[1]).toEqual({ id: "c", label: "Cherries" });
  expect(Object.keys(props.items[1] ?? {})).toEqual(["id", "label"]);
  const [apples, cherries, bananas] = props.items as [Item, Item, Item];
  props.onChange({ selectedItems: [bananas, cherries, apples] });
  expect(onChange).toHaveBeenLastCalledWith(["a", "c", "b"]);
  // The count tag's clear button unchecks everything.
  props.onChange({ selectedItems: [] });
  expect(onChange).toHaveBeenLastCalledWith([]);
  props.onChange({ selectedItems: null });
  expect(onChange).toHaveBeenLastCalledWith([]);
});

it("names each entry for a screen reader and shows its detail after its label", () => {
  const props = captured([]);
  const [apples, cherries, bananas] = props.items as [Item, Item, Item];
  expect(props.itemToString(apples)).toBe("Apples, 3 results");
  expect(props.itemToString(cherries)).toBe("Cherries");
  expect(props.itemToString(null)).toBe("");
  expect(renderToStaticMarkup(props.itemToElement(bananas))).toBe(
    '<span class="code60-multi-select-option"><span>Bananas</span><span class="code60-multi-select-option-detail">0</span></span>',
  );
  expect(renderToStaticMarkup(props.itemToElement(cherries))).toBe(
    '<span class="code60-multi-select-option"><span>Cherries</span></span>',
  );
});
