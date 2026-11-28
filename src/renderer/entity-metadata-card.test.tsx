import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EntityMetadataCard } from "./entity-metadata-card.js";

describe("EntityMetadataCard (UX-4.1.4)", () => {
  it("renders a Carbon Tile with labeled key-value fields and no tag pills", () => {
    const html = renderToStaticMarkup(
      <EntityMetadataCard
        label="Prompt details"
        fields={[
          { label: "ID", value: "contract.operating", mono: true },
          { label: "Access", value: "Editable" },
          { label: "Status", value: "Unsaved changes", tone: "accent" },
          false,
          null,
        ]}
      />,
    );
    expect(html).toContain("cds--tile");
    expect(html).toContain("entity-metadata-card");
    expect(html).toContain('aria-label="Prompt details"');
    expect(html).toContain('<dt class="entity-metadata-label">ID</dt>');
    expect(html).toContain("entity-metadata-value--mono");
    expect(html).toContain(">contract.operating</dd>");
    expect(html).toContain('data-tone="accent"');
    expect(html).not.toContain("cds--tag");
  });

  it("supports compact layout and returns empty output when all fields are omitted", () => {
    const compact = renderToStaticMarkup(
      <EntityMetadataCard
        compact
        label="Match details"
        fields={[{ label: "Language", value: "TypeScript" }]}
      />,
    );
    expect(compact).toContain("entity-metadata-card--compact");
    expect(compact).toContain(">TypeScript</dd>");

    const empty = renderToStaticMarkup(
      <EntityMetadataCard label="Empty" fields={[false, null, undefined]} />,
    );
    expect(empty).toBe("");
  });
});
