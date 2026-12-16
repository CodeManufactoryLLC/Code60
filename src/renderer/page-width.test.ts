import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { renderedPages } from "./navigation.js";
import { pageWidth } from "./page-width.js";

const styles = readFileSync(new URL("./carbon/application.scss", import.meta.url), "utf8");

it("keeps full width for dense tables, boards and workbenches only", () => {
  const full = renderedPages.filter(({ id }) => pageWidth(id) === "full").map(({ id }) => id);
  expect(full.sort()).toEqual(
    [
      "chat",
      "configurations",
      "debugger",
      "events",
      "factory",
      "health-check",
      "heartbeat",
      "logs",
      "memories",
      "messages",
      "mission-control",
      "polling",
      "projects",
      "sessions",
      "usage",
      "worktrees",
    ].sort(),
  );
  for (const id of [
    "settings",
    "inbox",
    "github",
    "mcp-servers",
    "system-manager",
    "prompts",
  ] as const)
    expect(pageWidth(id)).toBeUndefined();
});

it("caps every other page's header and body at the standard content width", () => {
  expect(styles).toContain("--page-content-max: 64rem;");
  expect(styles).toContain(".page-panel:not([data-page-width='full'])");
  expect(styles).toContain(
    "> .content-page-header-slot { max-inline-size: var(--page-content-max); }",
  );
  expect(styles).toContain("padding-inline-end: max(0px, 100% - var(--page-content-max));");
  expect(styles).toContain("#panel-settings:has(.settings-section) { --page-content-max: 46rem; }");
});
