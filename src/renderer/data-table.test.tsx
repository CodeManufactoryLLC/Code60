import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { activatesRow, DataTable, orderedRows } from "./data-table.js";
import { TablePreview } from "./table-preview.js";
import { defaultView } from "./table-view.js";
import { defaultTextStyles } from "./typography.js";

it("sorts roots stably by raw values without losing a selected row's identity or mixing children", () => {
  const rows = [
    { id: "b", count: 8 },
    { id: "child", count: 1, parent: "a" },
    { id: "a", count: 12 },
    { id: "c", count: 8 },
  ];
  const original = structuredClone(rows);
  expect(
    orderedRows(
      rows,
      { key: "count", desc: true },
      () => true,
      (row) => row.parent,
    ).map((row) => row.id),
  ).toEqual(["a", "b", "c"]);
  expect(
    orderedRows(
      rows,
      { key: "count", desc: false },
      (row) => row.count > 8,
      (row) => row.parent,
    ).map((row) => row.id),
  ).toEqual(["a"]);
  expect(rows).toEqual(original);
});
it("previews real Carbon table density, saved widths, order, hidden columns and line choices", () => {
  const view = {
    ...defaultView({
      lines: { horizontal: false, vertical: true, heading: true },
      density: "high",
      fit: false,
    }),
    order: ["b", "a"],
    hidden: ["c"],
    widths: { b: 320 },
  };
  const html = renderToStaticMarkup(
    <TablePreview
      tableId="logs"
      columns={[
        { key: "a", title: "First", width: 120 },
        { key: "b", title: "Second", width: 160 },
        { key: "c", title: "Hidden", width: 80 },
      ]}
      view={view}
      actions
      textStyles={defaultTextStyles}
    />,
  );
  expect(html).toContain('aria-label="Table appearance preview"');
  expect(html).toContain("cds--data-table--sm");
  expect(html).not.toContain("<canvas");
  expect(html.indexOf(">Second<")).toBeLessThan(html.indexOf(">First<"));
  expect(html).not.toContain(">Hidden<");
  expect(html).toContain("width:320px");
  expect(html).toContain('data-horizontal="false"');
  expect(html).toContain('data-fit-columns="false"');
});
it("omits selection radios, search, filters and sortable headers when disabled", () => {
  const html = renderToStaticMarkup(
    <DataTable
      tableId="mcp-servers"
      rows={[{ id: "deepwiki", label: "DeepWiki", enabled: "Yes", source: "User" }]}
      columns={[
        { key: "label", title: "Label", width: 180 },
        { key: "enabled", title: "Enabled", width: 90 },
        { key: "source", title: "Source", width: 160 },
      ]}
      initialSort="label"
      display={(row, key) => row[key]}
      selected="deepwiki"
      onSelect={() => {}}
      onActions={() => {}}
      lines={{ horizontal: true, vertical: false, heading: true }}
      density="medium"
      fit
      textStyles={defaultTextStyles}
      selectable={false}
      searchable={false}
      filterable={false}
      sortable={false}
      configurable={false}
    />,
  );
  expect(html).not.toContain('type="radio"');
  expect(html).not.toContain("Select row");
  expect(html).not.toContain("Search MCP Servers");
  expect(html).not.toContain("Column filter and sort");
  expect(html).not.toContain("Table settings");
  expect(html).not.toContain("MCP Servers controls");
  expect(html).not.toContain("cds--table-sort");
  expect(html).toContain(">Label<");
  expect(html).toContain(">Enabled<");
  expect(html).toContain(">Source<");
  expect(html).toContain(">Actions<");
});

const activationTable = (onActivate?: (id: string) => void) =>
  renderToStaticMarkup(
    <DataTable
      tableId="mcp-servers"
      rows={[
        { id: "deepwiki", label: "DeepWiki", enabled: "Yes" },
        { id: "context7", label: "Context7", enabled: "No" },
      ]}
      columns={[
        { key: "label", title: "Label", width: 180 },
        { key: "enabled", title: "Enabled", width: 90 },
      ]}
      initialSort="label"
      display={(row, key) => row[key]}
      selected="deepwiki"
      onSelect={() => {}}
      onActions={() => {}}
      {...(onActivate ? { onActivate } : {})}
      lines={{ horizontal: true, vertical: false, heading: true }}
      density="medium"
      fit
      textStyles={defaultTextStyles}
    />,
  );
it("leaves rows unfocusable and the markup unchanged without onActivate", () => {
  const html = activationTable();
  const rows = html.match(/<tr[^>]*data-row-id="[^"]+"[^>]*>/g) ?? [];
  expect(rows).toHaveLength(2);
  for (const row of rows) expect(row).not.toContain("tabindex");
  expect(html).not.toMatch(/<tr[^>]*tabindex/);
});
it("makes every body row a keyboard stop when onActivate is given", () => {
  const rows = activationTable(() => {}).match(/<tr[^>]*data-row-id="[^"]+"[^>]*>/g) ?? [];
  expect(rows).toHaveLength(2);
  for (const row of rows) expect(row).toContain('tabindex="0"');
  // Rows differ from the default markup only by their tabindex.
  expect(activationTable(() => {}).replaceAll(' tabindex="0"', "")).toBe(activationTable());
});
it("activates a row only for Enter on the row itself, not on a control inside it", () => {
  expect(activatesRow({ key: "Enter", onRow: true, fromControl: false })).toBe(true);
  expect(activatesRow({ key: " ", onRow: true, fromControl: false })).toBe(false);
  expect(activatesRow({ key: "Enter", onRow: false, fromControl: false })).toBe(false);
  expect(activatesRow({ key: "Enter", onRow: true, fromControl: true })).toBe(false);
});

const emptyTable = (loading?: boolean) =>
  renderToStaticMarkup(
    <DataTable
      tableId="logs"
      rows={[] as { id: string; label: string }[]}
      columns={[{ key: "label", title: "Label", width: 180 }]}
      initialSort="label"
      display={(row, key) => row[key]}
      selected={undefined}
      onSelect={() => {}}
      {...(loading === undefined ? {} : { loading })}
      lines={{ horizontal: true, vertical: false, heading: true }}
      density="medium"
      fit
      textStyles={defaultTextStyles}
    />,
  );
it("says a table is empty only once its rows have been read", () => {
  const reading = emptyTable(true);
  expect(reading).not.toContain("No rows yet.");
  expect(reading).toContain('aria-busy="true"');
  const read = emptyTable(false);
  expect(read).toContain("No rows yet.");
  expect(read).not.toContain("aria-busy");
  expect(emptyTable()).toContain("No rows yet.");
});
