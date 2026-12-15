import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AskPageBar, sentPage } from "./ask-page-bar.js";
import type { AskPage } from "./ask-store.js";

const page: AskPage = {
  label: "Workflow: Ship it",
  page: { kind: "workflow", project: "/repo", workflowId: "00000000-0000-4000-8000-000000000001" },
};

describe("the page a message carries", () => {
  it("is the shown page until the person removes it, and comes back for another page", () => {
    expect(sentPage(undefined, undefined)).toBeUndefined();
    const sent = sentPage(page, undefined);
    expect(sent?.page).toEqual(page.page);
    expect(sentPage(page, sent?.key)).toBeUndefined();
    const other = { ...page, page: { kind: "project" as const, project: "/other" } };
    expect(sentPage(other, sent?.key)?.page).toEqual(other.page);
  });

  it("shows as a removable tag, or as a tag that adds it back", () => {
    const bar = (included: boolean) =>
      renderToStaticMarkup(
        <AskPageBar
          page={page}
          included={included}
          disabled={false}
          onRemove={() => {}}
          onInclude={() => {}}
        />,
      );
    expect(bar(true)).toContain('aria-label="Remove Workflow: Ship it"');
    expect(bar(false)).toContain("Add Workflow: Ship it");
    expect(bar(true)).toContain("cds--tag");
    expect(bar(false)).toContain("composer-tag-add");
  });
});
