import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SystemPage } from "./system-page.js";

describe("System page", () => {
  it("lists every system destination as a plain list, without descriptions or artwork", () => {
    const html = renderToStaticMarkup(<SystemPage database="/db" onOpen={() => {}} />);
    expect(html).toContain('id="system-title" class="content-page-title"');
    expect(html).toContain('<span class="page-title-text">System</span>');
    expect(html.match(/class="navigation-list-row"/g)).toHaveLength(10);
    expect([...html.matchAll(/aria-label="Open ([^"]+)"/g)].map((match) => match[1])).toEqual([
      "Codebase Index",
      "Data Viewer",
      "Debugger",
      "Health Check",
      "Maintenance",
      "Memory",
      "OpenSpec",
      "Services",
      "Specs",
      "Usage",
    ]);
    expect(html).not.toContain("task-index-label");
    expect(html).not.toContain('class="navigation-icon"');
    expect(html).not.toContain("cds--tile");
  });

  it("opens pages and the Memory settings section, and gates database pages", () => {
    const onOpen = vi.fn();
    const page = SystemPage({ database: null, onOpen });
    const cards = page.props.cards as { id: string; available: boolean }[];
    for (const card of cards) page.props.onOpen(card);
    expect(onOpen.mock.calls.map(([id]) => id)).toEqual(cards.map(({ id }) => id));
    expect(cards.filter(({ available }) => !available).map(({ id }) => id)).toEqual([
      "openspec",
      "specs",
    ]);
    const html = renderToStaticMarkup(<SystemPage database={null} onOpen={() => {}} />);
    expect(html.match(/<button[^>]*data-feature="specs"[^>]*>/)?.[0]).toContain("disabled");
  });
});
