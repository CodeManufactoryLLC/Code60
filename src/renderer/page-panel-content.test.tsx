import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PagePanelContent, skipsHiddenRender } from "./page-panel-content.js";

const props = (hidden: boolean, scope = "project") => ({ hidden, scope, children: null });

it("skips shell renders only while a page stays hidden in the same scope", () => {
  expect(skipsHiddenRender(props(true), props(true))).toBe(true);
  // Leaving or entering the page renders it, so it sees its active flag change.
  expect(skipsHiddenRender(props(false), props(true))).toBe(false);
  expect(skipsHiddenRender(props(true), props(false))).toBe(false);
  expect(skipsHiddenRender(props(false), props(false))).toBe(false);
  // A new database or project replaces stale views at once, even on hidden pages.
  expect(skipsHiddenRender(props(true, "project"), props(true, "other"))).toBe(false);
});

it("renders its page unchanged", () => {
  expect(
    renderToStaticMarkup(
      <PagePanelContent hidden={false} scope="project">
        <p>Page</p>
      </PagePanelContent>,
    ),
  ).toBe("<p>Page</p>");
});
