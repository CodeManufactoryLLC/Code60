import { describe, expect, it } from "vitest";
import { initialTabs, shownPage, updateTabs, withRequested } from "./tabs.js";

describe("page tabs", () => {
  it("starts on Chat with permanent tabs including app-wide Logs and Commands", () => {
    expect(initialTabs).toEqual({
      open: [
        "home",
        "logs",
        "chat",
        "sessions",
        "messages",
        "events",
        "search",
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
        "container-preview",
        "token-vision",
        "debugger",
        "projects",
        "inbox",
        "schedules",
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
    expect(updateTabs(settings, { type: "open", id: "settings" })).toBe(settings);
    expect(updateTabs(settings, { type: "select", id: "settings" })).toBe(settings);
    expect(updateTabs(settings, { type: "close", id: "settings" })).toBe(settings);
    expect(updateTabs(settings, { type: "select", id: "chat" })).toEqual(initialTabs);
  });
  it("opens the retired Scheduled Jobs page on Schedules", () => {
    for (const [id, type, page] of [
      ["automations", "open", "schedules"],
      ["automations", "select", "schedules"],
    ] as const) {
      const result = updateTabs(initialTabs, { type, id });
      expect(result).toEqual({ open: initialTabs.open, active: page, requested: id });
    }
    const schedules = updateTabs(initialTabs, { type: "open", id: "schedules" });
    expect(schedules).toEqual({ open: initialTabs.open, active: "schedules" });
    expect(shownPage(schedules)).toBe("schedules");
    const asked = withRequested(schedules, "automations");
    expect(withRequested(asked, undefined)).toEqual(schedules);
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
  it("shows no page once the last tab closes, until any page is chosen", () => {
    const settings = updateTabs(initialTabs, { type: "open", id: "settings" });
    const none = updateTabs(settings, { type: "clear" });
    expect(none).toEqual({ open: initialTabs.open, active: "settings", empty: true });
    expect(updateTabs(none, { type: "clear" })).toBe(none);
    // Choosing the page that was on show brings it back as well as any other.
    expect(updateTabs(none, { type: "select", id: "settings" })).toEqual(settings);
    expect(updateTabs(none, { type: "open", id: "chat" })).toEqual(initialTabs);
    expect(updateTabs(none, { type: "select", id: "system" })).toEqual({
      ...settings,
      requested: "system",
    });
  });
});
