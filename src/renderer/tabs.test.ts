import { describe, expect, it } from "vitest";
import { initialTabs, shownPage, updateTabs, withRequested } from "./tabs.js";

describe("page tabs", () => {
  it("starts on Chat with permanent tabs including app-wide Logs and Commands", () => {
    expect(initialTabs).toEqual({
      open: [
        "home",
        "rag",
        "logs",
        "contributor-tools",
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
        "apps",
        "memories",
        "system-manager",
        "tables",
        "advanced",
        "experiments",
        "custom-agents",
        "assistants",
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
  it("opens Workflows and Scheduled Jobs as Factory tabs, remembering which was asked for", () => {
    for (const [id, type] of [
      ["workflows", "open"],
      ["automations", "select"],
    ] as const) {
      const result = updateTabs(initialTabs, { type, id });
      expect(result).toEqual({ open: initialTabs.open, active: "factory", requested: id });
    }
    const factory = updateTabs(initialTabs, { type: "open", id: "factory" });
    expect(factory).toEqual({ open: initialTabs.open, active: "factory" });
    // The sidebar and history follow the tab page shown, and a Factory tab click changes it.
    expect(shownPage(factory)).toBe("factory");
    const templates = withRequested(factory, "workflows");
    expect(shownPage(templates)).toBe("workflows");
    expect(withRequested(templates, undefined)).toEqual(factory);
    // Another page in front shows itself, whatever was asked for before.
    expect(shownPage({ ...templates, active: "chat" })).toBe("chat");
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
