import { describe, expect, it } from "vitest";
import { initialTabs, shownPage, updateTabs, withRequested } from "./tabs.js";

describe("page tabs", () => {
  it("starts on Chat with permanent tabs including app-wide Logs and Commands", () => {
    expect(initialTabs).toEqual({
      open: [
        "home",
        "rag",
        "logs",
        "chat",
        "episodic-memory",
        "sessions",
        "messages",
        "events",
        "search",
        "configurations",
        "worktrees",
        "polling",
        "prompts",
        "commands",
        "settings",
        "memories",
        "system-manager",
        "tables",
        "providers",
        "mcp-servers",
        "github",
        "web-server",
        "health-check",
        "usage",
        "heartbeat",
        "vector-search",
        "mission-control",
        "clone-code60",
        "container-preview",
        "token-vision",
        "debugger",
        "decision-model",
        "projects",
        "inbox",
        "openspec",
        "specs",
        "factory",
        "system",
      ],
      active: "chat",
    });
    for (const id of initialTabs.open) {
      expect(updateTabs(initialTabs, { type: "close", id })).toBe(initialTabs);
    }
  });
  it("selects the existing Settings tab without duplicating it", () => {
    const settings = updateTabs(initialTabs, { type: "open", id: "settings" });
    expect(settings.open).toBe(initialTabs.open);
    expect(settings.active).toBe("settings");
    expect(updateTabs(settings, { type: "open", id: "settings" })).toEqual(settings);
    expect(updateTabs(settings, { type: "close", id: "settings" })).toBe(settings);
    expect(updateTabs(settings, { type: "select", id: "chat" })).toEqual(initialTabs);
  });
  it("opens the retired Workflows and Scheduled Jobs pages on the Factory", () => {
    for (const [id, type] of [
      ["workflows", "open"],
      ["automations", "select"],
    ] as const) {
      const result = updateTabs(initialTabs, { type, id });
      expect(result).toEqual({ open: initialTabs.open, active: "factory", requested: id });
    }
    const factory = updateTabs(initialTabs, { type: "open", id: "factory" });
    expect(factory).toEqual({ open: initialTabs.open, active: "factory" });
    expect(shownPage(factory)).toBe("factory");
    const asked = withRequested(factory, "workflows");
    expect(withRequested(asked, undefined)).toEqual(factory);
    // Another page in front shows itself, whatever was asked for before.
    expect(shownPage({ ...asked, active: "chat" })).toBe("chat");
  });
  it("routes legacy Files actions to Chat without recreating a Files page", () => {
    const settings = updateTabs(initialTabs, { type: "select", id: "settings" });
    for (const type of ["open", "select"] as const) {
      const result = updateTabs(settings, { type, id: "files" });
      expect(result.active).toBe("chat");
      expect(result.open).not.toContain("files");
    }
  });
});
