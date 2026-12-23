import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PanelShell } from "./panel-shell.js";

const render = (open: boolean, selectedId: number | null = 1) =>
  renderToStaticMarkup(
    <PanelShell
      tabs={[{ id: 1, title: "src/main.ts" }]}
      selectedId={selectedId}
      open={open}
      active
      name="Document"
      id="files"
      emptyLabel="Open a document"
    >
      {() => <p>Retained preview</p>}
    </PanelShell>,
  );

it("names the document it shows and leaves choosing a tab to the tab strip", () => {
  const html = render(true);
  expect(html).toContain('id="files"');
  expect(html).toContain('aria-label="Document: src/main.ts"');
  expect(html).toContain("Retained preview");
  expect(html).not.toContain("hidden");
  expect(html).not.toMatch(/<button|role="combobox"|role="tab/);
});

it("keeps closed content mounted but out of sight and out of reach", () => {
  const html = render(false);
  expect(html).toMatch(/<section[^>]*hidden=""[^>]*inert=""/);
  expect(html).toContain("Retained preview");
});

it("says what to do when no document is selected", () => {
  expect(render(true, null)).toContain('aria-label="Open a document"');
});
