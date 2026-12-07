import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

describe("Monaco's internal Sash", () => {
  // The module needs a window, so check its source for the members
  // src/renderer/monaco-internals.d.ts declares (used by src/renderer/monaco-sash.ts).
  // A Monaco upgrade that renames or drops one fails here instead of at run time.
  it("still exports the members the workbench relies on", () => {
    const require = createRequire(import.meta.url);
    const source = readFileSync(
      require.resolve("monaco-editor/base/browser/ui/sash/sash.js"),
      "utf8",
    );
    for (const member of [
      "export { OrthogonalEdge, Sash }",
      "constructor(container, layoutProvider, options)",
      "get onDidStart()",
      "get onDidChange()",
      "get onDidEnd()",
      "get onDidReset()",
      "layout() {",
      "getVerticalSashLeft(this)",
      "getVerticalSashTop(this)",
      "getVerticalSashHeight(this)",
      "getHorizontalSashTop(this)",
      "getHorizontalSashLeft(this)",
      "getHorizontalSashWidth(this)",
      "this.el = append(container",
    ]) {
      expect(source, member).toContain(member);
    }
  });
});
