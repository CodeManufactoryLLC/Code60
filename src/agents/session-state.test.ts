import { describe, expect, it } from "vitest";
import {
  defaultableSelections,
  emptySessionState,
  sessionStateSchema,
  supportsModeChange,
} from "../contracts/index.js";
import { SessionStateTracker } from "./session-state.js";

const at = "2026-11-07T12:00:00.000Z";
const mode = {
  id: "permissions",
  name: "Permissions",
  category: "mode",
  type: "select",
  currentValue: "ask",
  options: [
    { value: "ask", name: "Ask for approval" },
    { value: "full", name: "Full Access" },
  ],
};
const model = {
  ...mode,
  id: "model",
  category: "model",
  currentValue: "m1",
  options: [
    { group: "recommended", name: "Recommended", options: [{ value: "m1", name: "Model One" }] },
  ],
};
const toggle = { id: "fast", name: "Fast mode", type: "boolean", currentValue: true };
const modes = { currentModeId: "legacy", availableModes: [{ id: "legacy", name: "Legacy" }] };

describe("ACP session state", () => {
  it("tracks boolean settings through setup and updates, dropping malformed values", () => {
    const tracker = new SessionStateTracker(() => at);
    tracker.setup({ configOptions: [toggle, { ...toggle, id: "bad", currentValue: "false" }] });
    expect(sessionStateSchema.parse(tracker.state).settings?.controls).toEqual([
      {
        id: "fast",
        name: "Fast mode",
        kind: "boolean",
        currentValue: "true",
        options: [
          { value: "true", name: "On" },
          { value: "false", name: "Off" },
        ],
      },
    ]);
    expect(
      supportsModeChange(tracker.state, { source: "config", configId: "fast", value: "false" }),
    ).toBe(true);
    tracker.update({
      sessionUpdate: "config_option_update",
      configOptions: [{ ...toggle, category: null, currentValue: false }],
    });
    expect(tracker.state.settings?.controls[0]?.currentValue).toBe("false");
  });

  it("keeps booleans out of model, modes and role defaults regardless of category", () => {
    const tracker = new SessionStateTracker(() => at);
    tracker.config([
      { ...toggle, category: "model" },
      { ...toggle, id: "quiet", category: "mode" },
      model,
      mode,
    ]);
    expect(tracker.state.settings?.controls).toMatchObject([
      { id: "fast", kind: "boolean", category: "model" },
      { id: "quiet", kind: "boolean", category: "mode" },
      { id: "model" },
    ]);
    expect(tracker.state.model?.id).toBe("m1");
    expect(tracker.state.modes?.controls.map((control) => control.id)).toEqual(["permissions"]);
    expect(defaultableSelections(tracker.state).map((selection) => selection.configId)).toEqual([
      "model",
    ]);
  });

  it("applies duplicate and count limits across selects and booleans", () => {
    const tracker = new SessionStateTracker(() => at);
    const flags = Array.from({ length: 33 }, (_, i) => ({ ...toggle, id: String(i) }));
    tracker.config([model, { ...toggle, id: model.id }, ...flags]);
    expect(tracker.state.model).toBeNull();
    expect(tracker.state.settings?.controls.map((control) => control.id)).toEqual(
      flags.slice(0, 32).map((flag) => flag.id),
    );
  });

  it("reads saved settings without a kind as selects", () => {
    const saved = sessionStateSchema.parse({
      ...emptySessionState(),
      settings: {
        confirmed: true,
        reportedAt: at,
        controls: [
          {
            id: "model",
            name: "Model",
            category: "model",
            currentValue: "m1",
            options: [{ value: "m1", name: "Model One" }],
          },
        ],
      },
    });
    expect(defaultableSelections(saved)).toEqual([
      { configId: "model", value: "m1", name: "Model One", category: "model" },
    ]);
  });

  it("retains reasoning and uncategorized selects, replaces dependent choices, and saves only confirmed defaults", () => {
    const tracker = new SessionStateTracker(() => at);
    const reasoning = {
      ...mode,
      id: "effortLevel",
      category: "thought_level",
      currentValue: "low",
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    };
    tracker.setup({
      configOptions: [reasoning, model, mode, { ...mode, id: "other", category: null }],
    });
    expect(tracker.state.settings?.controls.map((c) => c.id)).toEqual([
      "effortLevel",
      "model",
      "other",
    ]);
    expect(tracker.state.settings?.controls[1]?.options[0]).toMatchObject({
      group: "Recommended",
      groupId: "recommended",
    });
    expect(defaultableSelections(tracker.state).map((c) => c.configId)).toEqual([
      "model",
      "effortLevel",
    ]);
    expect(
      supportsModeChange(tracker.state, { source: "config", configId: "other", value: "full" }),
    ).toBe(true);
    tracker.unconfirmed();
    expect(defaultableSelections(tracker.state)).toEqual([]);
    tracker.config([
      { ...model, currentValue: "m2", options: [{ value: "m2", name: "Model Two" }] },
      { ...reasoning, currentValue: "auto", options: [{ value: "auto", name: "Automatic" }] },
    ]);
    expect(tracker.state.settings?.confirmed).toBe(true);
    expect(
      supportsModeChange(tracker.state, {
        source: "config",
        configId: "effortLevel",
        value: "high",
      }),
    ).toBe(false);
    expect(defaultableSelections(tracker.state).map((c) => c.value)).toEqual(["m2", "auto"]);
  });
  it("prefers categorized config, preserves groups, and never infers unrelated controls", () => {
    const tracker = new SessionStateTracker(() => at);
    tracker.setup({
      configOptions: [model, mode, { ...mode, id: "other", category: undefined }],
      modes,
    });
    expect(tracker.state.model).toEqual({ id: "m1", name: "Model One", reportedAt: at });
    expect(tracker.state.modes?.controls).toHaveLength(1);
    expect(
      supportsModeChange(tracker.state, {
        source: "config",
        configId: "permissions",
        value: "full",
      }),
    ).toBe(true);
    expect(
      supportsModeChange(tracker.state, {
        source: "legacy",
        configId: "permissions",
        value: "full",
      }),
    ).toBe(false);
    tracker.update({ sessionUpdate: "current_mode_update", currentModeId: "legacy" });
    expect(tracker.state.modes?.controls[0]?.currentValue).toBe("ask");
    tracker.update({
      sessionUpdate: "config_option_update",
      configOptions: [{ ...mode, options: model.options, currentValue: "m1" }],
    });
    expect(tracker.state.modes?.controls[0]?.options[0]).toEqual({
      value: "m1",
      name: "Model One",
      group: "Recommended",
      groupId: "recommended",
    });
    expect(tracker.state.model).toBeNull();
  });

  it("uses legacy modes only when config is absent, and clears removed options", () => {
    const tracker = new SessionStateTracker(() => at);
    tracker.setup({ modes });
    expect(tracker.state.modes?.source).toBe("legacy");
    tracker.unconfirmed();
    expect(tracker.state.modes?.confirmed).toBe(false);
    tracker.update({ sessionUpdate: "current_mode_update", currentModeId: "legacy" });
    expect(tracker.state.modes?.confirmed).toBe(true);
    tracker.setup({ configOptions: [], modes });
    expect(tracker.state.modes).toBeNull();
    tracker.setup({ configOptions: [mode] });
    tracker.update({ sessionUpdate: "config_option_update", configOptions: [] });
    expect(tracker.state.modes).toBeNull();
  });

  it("deduplicates reports, permits compaction/zero capacity, and ignores invalid usage", () => {
    const tracker = new SessionStateTracker(() => at);
    tracker.update({ sessionUpdate: "usage_update", used: 150, size: 200, cost: { amount: 999 } });
    const first = tracker.state;
    tracker.update({ sessionUpdate: "usage_update", used: 150, size: 200 });
    expect(tracker.state).toBe(first);
    for (const used of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, "20"]) {
      tracker.update({ sessionUpdate: "usage_update", used, size: 200 });
      expect(tracker.state).toBe(first);
    }
    tracker.update({ sessionUpdate: "usage_update", used: 20, size: 200 });
    expect(tracker.state.usage).toEqual({ used: 20, size: 200, reportedAt: at });
    tracker.update({ sessionUpdate: "usage_update", used: 0, size: 0 });
    expect(tracker.state.usage?.size).toBe(0);
    tracker.setup({});
    expect(tracker.state.usage?.used).toBe(0);
  });

  it("falls back to the model ID and ignores malformed/unsupported config", () => {
    const tracker = new SessionStateTracker(() => at);
    tracker.setup({
      configOptions: [
        { ...model, currentValue: "unknown" },
        { ...mode, type: "boolean" },
        { ...mode, id: "x".repeat(257) },
      ],
    });
    expect(tracker.state.model?.name).toBe("unknown");
    expect(tracker.state.modes).toBeNull();
    tracker.setup({ configOptions: [mode] });
    const previous = tracker.state;
    tracker.update({ sessionUpdate: "config_option_update", configOptions: [mode] });
    expect(tracker.state).toEqual(previous);
  });

  describe("session info", () => {
    const clock = () => {
      let tick = 0;
      return () => new Date(Date.parse(at) + tick++ * 1000).toISOString();
    };
    const early = "2026-11-07T10:00:00.000Z";
    const late = "2026-11-07T11:00:00.000Z";

    it("fills info from a title", () => {
      const tracker = new SessionStateTracker(() => at);
      expect(tracker.state.info).toBeNull();
      tracker.update({ sessionUpdate: "session_info_update", title: "Fix login", updatedAt: late });
      expect(tracker.state.info).toEqual({ title: "Fix login", updatedAt: late, reportedAt: at });
      expect(sessionStateSchema.parse(tracker.state).info?.title).toBe("Fix login");
      const untimed = new SessionStateTracker(() => at);
      untimed.update({ sessionUpdate: "session_info_update", title: "No time" });
      expect(untimed.state.info).toEqual({ title: "No time", updatedAt: null, reportedAt: at });
    });

    it("ignores an update older than the last applied one", () => {
      const tracker = new SessionStateTracker(() => at);
      tracker.update({ sessionUpdate: "session_info_update", title: "New", updatedAt: late });
      const applied = tracker.state;
      tracker.update({ sessionUpdate: "session_info_update", title: "Old", updatedAt: early });
      expect(tracker.state).toBe(applied);
      // Times are compared as instants, not as text.
      tracker.update({
        sessionUpdate: "session_info_update",
        title: "Old",
        updatedAt: "2026-11-07T11:30:00.000+02:00",
      });
      expect(tracker.state).toBe(applied);
      // An update without a time is never older, and does not move the time back.
      tracker.update({ sessionUpdate: "session_info_update", title: "Untimed" });
      expect(tracker.state.info).toEqual({ title: "Untimed", updatedAt: late, reportedAt: at });
      tracker.update({ sessionUpdate: "session_info_update", title: "Old", updatedAt: early });
      expect(tracker.state.info?.title).toBe("Untimed");
    });

    it("keeps the current title when the title is null or missing", () => {
      const tracker = new SessionStateTracker(() => at);
      tracker.update({ sessionUpdate: "session_info_update", title: "Kept", updatedAt: early });
      tracker.update({ sessionUpdate: "session_info_update", title: null, updatedAt: late });
      expect(tracker.state.info).toEqual({ title: "Kept", updatedAt: late, reportedAt: at });
      const moved = "2026-11-07T11:30:00.000Z";
      tracker.update({ sessionUpdate: "session_info_update", updatedAt: moved });
      expect(tracker.state.info).toEqual({ title: "Kept", updatedAt: moved, reportedAt: at });
      const before = tracker.state;
      tracker.update({ sessionUpdate: "session_info_update", title: null });
      tracker.update({ sessionUpdate: "session_info_update" });
      expect(tracker.state).toBe(before);

      const empty = new SessionStateTracker(() => at);
      empty.update({ sessionUpdate: "session_info_update", title: null });
      empty.update({ sessionUpdate: "session_info_update" });
      expect(empty.state.info).toBeNull();
    });

    it("leaves reportedAt alone when an update changes nothing", () => {
      const tracker = new SessionStateTracker(clock());
      tracker.update({ sessionUpdate: "session_info_update", title: "Same", updatedAt: late });
      const first = tracker.state;
      tracker.update({ sessionUpdate: "session_info_update", title: "Same", updatedAt: late });
      tracker.update({ sessionUpdate: "session_info_update", title: "Same" });
      tracker.update({ sessionUpdate: "session_info_update", title: null, updatedAt: late });
      expect(tracker.state).toBe(first);
      tracker.update({ sessionUpdate: "session_info_update", title: "Changed", updatedAt: late });
      expect(tracker.state.info?.title).toBe("Changed");
      expect(tracker.state.info?.reportedAt).not.toBe(first.info?.reportedAt);
    });

    it("ignores an update that does not parse", () => {
      const tracker = new SessionStateTracker(() => at);
      tracker.update({ sessionUpdate: "session_info_update", title: "Good", updatedAt: late });
      const good = tracker.state;
      for (const bad of [
        { title: 7 },
        { title: "x".repeat(1025) },
        { title: "Bad", updatedAt: "not a time" },
        { title: "Bad", updatedAt: 1794000000000 },
        { title: "Bad", updatedAt: `2027-01-01T00:00:00.000Z${" ".repeat(64)}` },
      ]) {
        tracker.update({ sessionUpdate: "session_info_update", ...bad });
        expect(tracker.state).toBe(good);
      }
      // A rejected update must not move the time that later updates are compared with.
      tracker.update({ sessionUpdate: "session_info_update", title: "Next", updatedAt: late });
      expect(tracker.state.info?.title).toBe("Next");
    });

    it("still parses records saved before info existed", () => {
      const saved = { model: null, usage: null, modes: null };
      expect(sessionStateSchema.parse(saved).info).toBeUndefined();
      expect(sessionStateSchema.parse(emptySessionState()).info).toBeNull();
    });
  });
});
