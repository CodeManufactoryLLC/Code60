import { expect, it } from "vitest";
import { renderedPages } from "./navigation.js";
import { pageWidth } from "./page-width.js";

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
