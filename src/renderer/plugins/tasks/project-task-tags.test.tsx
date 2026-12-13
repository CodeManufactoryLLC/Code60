import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaskTags } from "./project-task-tags.js";

describe("Task tags", () => {
  it("renders nothing for a task without tags", () => {
    expect(renderToStaticMarkup(<TaskTags tags={[]} className="tags" />)).toBe("");
  });

  it("lists each tag as a titled Carbon tag in the given order", () => {
    const html = renderToStaticMarkup(<TaskTags tags={["UI", "needs review"]} className="tags" />);
    expect(html).toMatch(/^<ul class="tags" aria-label="Tags"><li>/);
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html.match(/cds--tag /g)).toHaveLength(2);
    expect(html).toContain('title="needs review"');
    expect(html.indexOf(">UI<")).toBeLessThan(html.indexOf(">needs review<"));
  });
});
