import { describe, expect, it } from "vitest";
import type { DesktopRun, KnownProject, OrchestrationChat, Snapshot } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { migrateAppearance, parseTheme } from "./appearance.js";
import { chatEventKey } from "./chats.js";
import { ALL_PROJECTS } from "./plugins/index.js";
import { findSessionRun, historyView, sessionRows, sessionsView } from "./session-presentation.js";
import { applyUpdate, type DesktopState, hasOrchestrationProvider } from "./snapshot-state.js";
import {
  parseFitColumns,
  parseRowDensity,
  parseTableLines,
  rowDensities,
} from "./table-preferences.js";
import { transcript } from "./transcript.js";
import { otherProjectHistory } from "./transcripts.js";
import {
  applyCase,
  defaultTextStyles,
  fontFamily,
  letterSpacing,
  migrateTypography,
  parseTextStyles,
  parseTypeface,
  resolveText,
  textRoles,
  textStyleProperties,
  typefaces,
} from "./typography.js";

/**
 * An app snapshot as these tests describe it: with the chat a window shows and the shown
 * project's folder, which `wire` drops before the update, as the backend no longer sends them.
 */
type Fixture = Snapshot & {
  chat: OrchestrationChat;
  directory: string | null;
  worktrees: null;
  files: null;
};
const wire = (fixture: Fixture): Snapshot => {
  const {
    chat: _chat,
    directory: _directory,
    worktrees: _worktrees,
    files: _files,
    ...rest
  } = fixture;
  return rest;
};
/** The chat each state's update showed, which `eventsOf` reads. */
const shownBy = new WeakMap<DesktopState, OrchestrationChat>();
const apply = (state: DesktopState | undefined, update: Fixture) => {
  const next = applyUpdate(state, wire(update));
  shownBy.set(next, update.chat);
  return next;
};
const snapshot = (revision: number, directory = "/repo"): Fixture => ({
  versions: {
    code60: "0.0.0-test",
    databaseSchema: 3,
    runRecordFormat: 1,
    acpProtocol: 1,
    mcpProtocol: "2025-11-25",
    electron: null,
    chromium: null,
    node: "22.12.0",
  },
  chats: [],
  chat: {
    run: null,
    directory: null,
    error: null,
    events: [],
    updates: { paused: false, pending: 0 },
  },
  orchestration: { provider: null, allowAll: true, connection: "idle", error: null },
  revision,
  database: "/db.sqlite",
  databaseError: null,
  configurations: [],
  commands: [],
  directory,
  agents: ["claude"],
  defaultAgent: "claude",
  maxParallel: 4,
  turnTimeout: "30m",
  runs: [],
  liveIds: [],
  active: false,
  warnings: [],
  events: [],
  worktrees: null,
  files: null,
  polling: { paused: false, sources: [] },
  prompts: [],
  workers: [],
});
/** The events of the chat the update reports, as the shown view reads them. */
/** A snapshot that lists its chat among `chats`, as the backend's always do. */
const listed = (value: Fixture): Fixture => ({ ...value, chats: [value.chat] });
const eventsOf = (state: DesktopState) => {
  const chat = shownBy.get(state);
  return chat ? (state.chatEventsByRun[chatEventKey(chat)] ?? []) : [];
};
const entry = (revision: number, text: string) => ({
  revision,
  event: { runId: "r1", at: "t", type: "message" as const, text },
});

it("retains submitted project-chat evidence separately when saved run IDs repeat", () => {
  const makeChat = (projectId: string, text: string) => ({
    ...snapshot(1).chat,
    kind: "project" as const,
    projectId,
    run: { id: "r1" } as NonNullable<OrchestrationChat["run"]>,
    events: [entry(1, text)],
  });
  const a = makeChat("project-a", "A reply");
  const b = makeChat("project-b", "B reply");
  const state = apply(undefined, { ...snapshot(1), chat: a, chats: [a, b] });
  expect(state.chatEventsByRun["project-a:r1"]).toMatchObject([{ text: "A reply" }]);
  expect(state.chatEventsByRun["project-b:r1"]).toMatchObject([{ text: "B reply" }]);
  const changed = apply(state, {
    ...snapshot(2),
    chat: { ...b, events: [] },
    chats: [
      { ...a, events: [] },
      { ...b, events: [] },
    ],
  });
  expect(eventsOf(changed)).toMatchObject([{ text: "B reply" }]);
  expect(changed.chatEventsByRun["project-a:r1"]).toMatchObject([{ text: "A reply" }]);
});

it("updates tool attribution without duplicating blocks and accepts corrected metadata", () => {
  const tool = {
    runId: "r",
    at: "t",
    type: "toolCall" as const,
    toolCallId: "m1",
    title: "Docs",
    kind: "fetch" as const,
    status: "pending",
  };
  const events: RunEvent[] = [
    { ...tool, mcp: { server: "context7" } },
    { ...tool, toolCallId: "native" },
    { ...tool, status: "completed", mcp: { server: "context7" } },
  ];
  const blocks = transcript(events);
  expect(blocks).toHaveLength(2);
  expect(blocks[0]).toMatchObject({ mcp: { server: "context7" }, text: "Docs\nfetch / completed" });
  expect(blocks[1]?.mcp).toBeUndefined();
  expect(transcript([...events, { ...tool, status: "completed" }])[0]?.mcp).toBeUndefined();
});

describe("desktop stream state", () => {
  it.each(["project", "relay"] as const)(
    "discards %s rewind caches and accepts the surviving prefix after a summary-only update",
    (kind) => {
      const initial = snapshot(10);
      const chat = {
        ...initial.chat,
        kind,
        generation: 1,
        run: {
          id: "r1",
          agent: "claude",
          status: "idle" as const,
          turns: 2,
          branch: null,
          worktree: "/chat",
          pending: [],
          stopping: false,
        },
        events: [entry(2, "surviving prefix"), entry(9, "discarded context")],
      };
      initial.chat = chat;
      initial.chats = [chat];
      const first = apply(undefined, initial);
      const summary: Fixture = {
        ...initial,
        revision: 11,
        summaryOnly: true,
        chat: { ...chat, rewindRevision: 1, events: [] },
      };
      summary.chats = [summary.chat];
      const rewound = apply(first, summary);
      expect(eventsOf(rewound)).toEqual([]);
      expect(rewound.chatEventRevisions?.r1).toBe(-1);
      const detail: Fixture = {
        ...summary,
        revision: 12,
        chat: { ...summary.chat, events: [entry(2, "surviving prefix")] },
      };
      delete detail.summaryOnly;
      detail.chats = [detail.chat];
      const restored = apply(rewound, detail);
      expect(eventsOf(restored)).toEqual([entry(2, "surviving prefix").event]);
      expect(eventsOf(apply(restored, { ...detail, revision: 13 }))).toEqual(eventsOf(restored));
    },
  );
  it("merges background chat events once and preserves them when selecting another chat", () => {
    const initial = snapshot(1);
    const makeChat = (id: string) => ({
      ...initial.chat,
      run: {
        id,
        agent: "claude",
        status: "idle" as const,
        turns: 0,
        branch: null,
        worktree: `/db/${id}`,
        pending: [],
        stopping: false,
      },
    });
    const first = makeChat("r1");
    const second = makeChat("r2");
    initial.chat = first;
    initial.chats = [first, second];
    const state = apply(undefined, initial);
    const next = snapshot(3, "/another-project");
    next.chat = second;
    next.chats = [
      { ...first, events: [entry(2, "background")] },
      {
        ...second,
        events: [
          { ...entry(3, "selected"), event: { ...entry(3, "selected").event, runId: "r2" } },
        ],
      },
    ];
    const merged = apply(state, next);
    expect(merged.chatEventsByRun.r1).toEqual([entry(2, "background").event]);
    expect(eventsOf(merged).map((event) => ("text" in event ? event.text : ""))).toEqual([
      "selected",
    ]);
    const selected = { ...next, revision: 4, chat: first };
    const switched = apply(merged, selected);
    expect(eventsOf(switched)).toEqual([entry(2, "background").event]);
    expect(switched.chatEventsByRun.r2).toHaveLength(1);
    expect(apply(undefined, next).chatEventsByRun).toEqual(merged.chatEventsByRun);
    const replaced = { ...selected, revision: 5, chats: [second], chat: second };
    expect(apply(switched, replaced).chatEventsByRun.r1).toBeUndefined();
  });

  it("retains orchestration messages across project changes, deduplicates reloads, and resets for replacement sessions", () => {
    const initial = snapshot(2);
    initial.chat.run = {
      id: "chat-1",
      agent: "claude",
      status: "idle",
      turns: 1,
      branch: null,
      worktree: "/db/.code60_workspace",
      pending: [],
      stopping: false,
    };
    const event = (revision: number, text: string, runId = "chat-1") => ({
      revision,
      event: { type: "message" as const, runId, at: "t", text },
    });
    initial.chat.events = [event(2, "one")];
    const first = apply(undefined, listed(initial));
    const switched = snapshot(3, "/other-project");
    switched.chat.run = initial.chat.run;
    switched.chat.events = [event(2, "one"), event(3, "two")];
    const next = apply(first, listed(switched));
    expect(eventsOf(next).map((entry) => (entry.type === "message" ? entry.text : ""))).toEqual([
      "one",
      "two",
    ]);
    expect(apply(next, listed(switched))).toBe(next);
    const reloaded = {
      ...switched,
      chat: { ...switched.chat, events: [event(2, "one"), event(3, "two")] },
    };
    expect(eventsOf(apply(undefined, listed(reloaded)))).toEqual(eventsOf(next));
    const replaced = snapshot(4);
    if (!initial.chat.run) throw new Error("Missing initial chat fixture");
    replaced.chat.run = { ...initial.chat.run, id: "chat-2" };
    replaced.chat.events = [event(3, "old"), event(4, "fresh", "chat-2")];
    expect(eventsOf(apply(next, listed(replaced)))).toEqual([event(4, "fresh", "chat-2").event]);
  });
  it("requires a saved, available orchestrator for splash entry", () => {
    const current = snapshot(1);
    expect(hasOrchestrationProvider(undefined)).toBe(false);
    expect(hasOrchestrationProvider(current)).toBe(false);
    current.orchestration.provider = "missing";
    expect(hasOrchestrationProvider(current)).toBe(false);
    current.orchestration.provider = "claude";
    expect(hasOrchestrationProvider(current)).toBe(false);
    current.agentSetup = {
      complete: true,
      primary: "claude",
      enabled: ["claude"],
      providers: [],
      session: null,
    };
    expect(hasOrchestrationProvider(current)).toBe(true);
    current.agents = [];
    expect(hasOrchestrationProvider(current)).toBe(false);
  });
  it("resets every appearance setting once, leaves other data intact, and preserves later choices", () => {
    const values = new Map([
      ["code60.theme", "dark"],
      ["code60.textStyles", '{"normalText":{"typeface":"georgia"}}'],
      ["code60.typeface", "d-din"],
      ["code60.tableLines", '{"horizontal":false}'],
      ["code60.rowDensity", "low"],
      ["code60.tableView.v1:sessions", "old presentation"],
      ["code60.fitColumns", "true"],
      ["code60.signals", "on"],
      ["code60.appearanceVersion", "signature-2"],
      ["unrelated", "keep"],
      ["code60.filters.v1:sessions:project", "saved definitions"],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    migrateAppearance(storage);
    expect([...values]).toEqual([
      ["code60.appearanceVersion", "theme-4"],
      ["unrelated", "keep"],
      ["code60.filters.v1:sessions:project", "saved definitions"],
    ]);
    expect(
      resolveText(parseTextStyles(storage.getItem("code60.textStyles")), "normalText").family,
    ).toMatch(/^"IBM Plex Sans"/);
    values.set("code60.theme", "light");
    values.set("code60.textStyles", '{"normalText":{"typeface":"georgia"}}');
    values.set("code60.tableLines", '{"horizontal":false,"vertical":false,"heading":false}');
    values.set("code60.rowDensity", "medium");
    const chosen = [...values];
    migrateAppearance(storage);
    expect([...values]).toEqual(chosen);
  });

  it("defaults to bold Grotesk headings, semibold labels and regular Plex body text", () => {
    for (const role of ["agentMessages", "humanMessages", "normalText"] as const)
      expect(resolveText(defaultTextStyles, role)).toMatchObject({
        family: fontFamily("ibm-plex-sans"),
        weight: 400,
      });
    for (const role of ["tableHeadings", "buttons"] as const)
      expect(resolveText(defaultTextStyles, role)).toMatchObject({
        family: fontFamily("ibm-plex-sans"),
        weight: 600,
      });
    for (const [role, size] of [
      ["pageTitles", 16],
      ["cardTitles", 22],
    ] as const)
      expect(resolveText(defaultTextStyles, role)).toMatchObject({
        family: fontFamily("space-grotesk"),
        size,
        weight: 700,
        case: undefined,
      });
    expect(textStyleProperties(defaultTextStyles)).toMatchObject({
      "--title-font": fontFamily("space-grotesk"),
      "--title-size": "16px",
      "--title-weight": "700",
      "--card-font": fontFamily("space-grotesk"),
      "--card-size": "22px",
      "--card-weight": "700",
      "--human-weight": "400",
      "--page-title-space-size": "64px",
    });
    expect(parseTextStyles(JSON.stringify(defaultTextStyles))).toEqual(defaultTextStyles);
    expect(defaultTextStyles.normalText).toEqual({});
  });

  it("updates only typography once and preserves sizes, case and later choices", () => {
    const values = new Map([
      ["code60.typographyVersion", "old"],
      ["code60.theme", "dark"],
      ["code60.tableView.v1:sessions", "saved layout"],
      [
        "code60.textStyles",
        JSON.stringify({
          normalText: { typeface: "georgia", weight: 700, size: 22, case: "lower" },
          humanMessages: { typeface: "ibm-plex-serif", weight: 600 },
        }),
      ],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    migrateTypography(storage);
    const styles = parseTextStyles(storage.getItem("code60.textStyles"));
    for (const role of Object.keys(defaultTextStyles) as (keyof typeof defaultTextStyles)[])
      expect(resolveText(styles, role)).toMatchObject({
        family: fontFamily(
          ["pageTitles", "cardTitles"].includes(role) ? "space-grotesk" : "ibm-plex-sans",
        ),
        weight: ["pageTitles", "cardTitles"].includes(role)
          ? 700
          : ["tableHeadings", "buttons"].includes(role)
            ? 600
            : 400,
      });
    expect(styles.normalText).toEqual({ size: 22, case: "lower" });
    expect(storage.getItem("code60.theme")).toBe("dark");
    expect(storage.getItem("code60.tableView.v1:sessions")).toBe("saved layout");
    expect(storage.getItem("code60.typographyVersion")).toBe("d-din-regular-1");
    storage.setItem("code60.textStyles", '{"normalText":{"typeface":"georgia","weight":700}}');
    const later = [...values];
    migrateTypography(storage);
    expect([...values]).toEqual(later);
  });

  it("uses the new defaults without resetting current saved typography choices", () => {
    const values = new Map([
      ["code60.appearanceVersion", "theme-4"],
      ["code60.typographyVersion", "d-din-regular-1"],
      [
        "code60.textStyles",
        JSON.stringify({
          buttons: { typeface: "ibm-plex-sans", size: 13, weight: 500, case: "upper" },
          normalText: { typeface: "georgia", size: 22 },
          pageTitles: { typeface: "d-din", size: 18, weight: 400 },
        }),
      ],
    ]);
    const before = [...values];
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    migrateAppearance(storage);
    migrateTypography(storage);
    expect([...values]).toEqual(before);
    const styles = parseTextStyles(storage.getItem("code60.textStyles"));
    expect(resolveText(styles, "buttons")).toMatchObject({
      family: fontFamily("ibm-plex-sans"),
      size: 13,
      weight: 500,
      case: "upper",
    });
    expect(resolveText(styles, "normalText")).toMatchObject({
      family: fontFamily("georgia"),
      size: 22,
    });
    expect(resolveText(styles, "agentMessages").family).toBe(fontFamily("ibm-plex-sans"));
    expect(resolveText(styles, "pageTitles")).toMatchObject({
      family: fontFamily("d-din"),
      size: 18,
      weight: 400,
    });
    expect(styles.cardTitles).toEqual({});
    expect(resolveText(styles, "cardTitles").family).toBe(fontFamily("space-grotesk"));
    expect(textStyleProperties(styles)["--nav-font-size"]).toBe("13px");
  });

  it("defaults navigation to 15px without changing other button sizes or saved overrides", () => {
    for (const stored of [null, "{}", '{"buttons":{"typeface":"georgia","weight":600}}']) {
      const styles = parseTextStyles(stored);
      expect(resolveText(styles, "buttons").size).toBe(13);
      expect(textStyleProperties(styles)).toMatchObject({
        "--button-size": "13px",
        "--nav-font-size": "15px",
      });
    }
    for (const size of [8, 13, 15, 16, 24, 32, 48]) {
      const styles = parseTextStyles(JSON.stringify({ buttons: { size } }));
      expect(textStyleProperties(styles)).toMatchObject({
        "--button-size": `${size}px`,
        "--nav-font-size": `${size}px`,
      });
      expect(parseTextStyles(JSON.stringify(styles)).buttons.size).toBe(size);
      delete styles.buttons.size;
      expect(textStyleProperties(styles)["--nav-font-size"]).toBe("15px");
    }
  });

  it("validates stored role styles without accepting arbitrary fonts or values", () => {
    const styles = parseTextStyles(
      JSON.stringify({
        tableHeadings: { typeface: "georgia", size: 18, weight: 700, case: "upper" },
        buttons: { typeface: "url(remote)", size: 65, weight: 800, case: "capitalize" },
        agentMessages: { size: 7 },
        humanMessages: { size: 12.5 },
        normalText: { size: "14" },
      }),
    );
    expect(styles.tableHeadings).toEqual({
      typeface: "georgia",
      size: 18,
      weight: 700,
      case: "upper",
    });
    expect(styles.buttons).toEqual({});
    expect(styles.agentMessages).toEqual({});
    expect(styles.humanMessages).toEqual({});
    expect(styles.normalText).toEqual({});
    for (const invalid of ["invalid", "null", "4"])
      expect(parseTextStyles(invalid)).toEqual(defaultTextStyles);
  });

  it("resolves independent roles, produces removable overrides, and changes only displayed case", () => {
    const styles = parseTextStyles(
      JSON.stringify({
        normalText: { typeface: "d-din", size: 22, weight: 700, case: "lower" },
        tableHeadings: { typeface: "georgia", size: 16, weight: 500, case: "upper" },
      }),
    );
    expect(resolveText(styles, "tableHeadings")).toEqual({
      family: "Georgia, serif",
      spacing: "normal",
      size: 16,
      weight: 500,
      case: "upper",
    });
    expect(resolveText(styles, "buttons")).toMatchObject({
      size: 13,
      weight: 600,
      case: undefined,
    });
    expect(resolveText(styles, "normalText")).toMatchObject({ weight: 700, case: "lower" });
    expect(textStyleProperties(styles)).toMatchObject({
      "--heading-size": "16px",
      "--heading-weight": "500",
      "--heading-case": "uppercase",
      "--text-size": "22px",
      "--text-case": "lowercase",
    });
    expect(textStyleProperties(defaultTextStyles)).toMatchObject({
      "--heading-size": "12px",
      "--heading-weight": "600",
      "--heading-case": undefined,
      "--text-size": "13px",
    });
    expect(applyCase("Agent ID", "upper")).toBe("AGENT ID");
    expect(applyCase("Agent ID", "lower")).toBe("agent id");
    expect(applyCase("Agent ID", undefined)).toBe("Agent ID");
    const preserveCase = parseTextStyles('{"tableHeadings":{"case":"none"}}');
    expect(resolveText(preserveCase, "tableHeadings").case).toBe("none");
    expect(textStyleProperties(preserveCase)["--heading-case"]).toBe("none");
    expect(applyCase("Agent ID", "none")).toBe("Agent ID");
  });
  it("keeps only Relay workers' events from app snapshots; a project's come from its details", () => {
    const relay = { record: { id: "r1" }, relay: { targetId: "t" } } as unknown as DesktopRun;
    let state = apply(undefined, { ...snapshot(5), events: [entry(1, "a"), entry(4, "b")] });
    expect(state.events.r1).toBeUndefined();
    state = apply(state, {
      ...snapshot(7),
      runs: [relay],
      events: [entry(4, "b"), entry(6, "c")],
    });
    expect(state.events.r1?.map((event) => event.type === "message" && event.text)).toEqual([
      "b",
      "c",
    ]);
    expect(apply(state, snapshot(5))).toBe(state);
    expect(apply(state, snapshot(7))).toBe(state);
  });

  it("clears transcripts when switching workspaces", () => {
    const state = apply(undefined, { ...snapshot(2), events: [entry(1, "private")] });
    expect(apply(state, snapshot(3, "/other")).events).toEqual({});
  });

  it("joins message chunks and updates tools without creating duplicate cards", () => {
    const base = { runId: "r1", at: "t" };
    const blocks = transcript([
      { ...base, type: "message", text: "<script>" },
      { ...base, type: "message", text: "literal text" },
      {
        ...base,
        type: "toolCall",
        toolCallId: "x",
        title: "test",
        kind: "execute",
        status: "pending",
      },
      {
        ...base,
        type: "toolCall",
        toolCallId: "x",
        title: "test",
        kind: "execute",
        status: "completed",
      },
      { ...base, type: "status", status: "idle", reason: "turn 1 ended: end_turn" },
      { ...base, type: "prompt", turn: 2, text: "next" },
      { ...base, type: "stderr", text: "diagnostics" },
      { ...base, type: "note", text: "Started a fresh session.", detail: "summary" },
      { ...base, type: "note", text: "Reconnected." },
    ]);
    expect(blocks.slice(4)).toEqual([
      { key: "7", type: "note", text: "Started a fresh session.", detail: "summary" },
      { key: "8", type: "note", text: "Reconnected." },
    ]);
    blocks.splice(4);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]?.text).toBe("<script>literal text");
    expect(blocks[1]?.text).toBe("test\nexecute / completed");
    // Status changes, speakers, and turn numbers are not shown in the chat.
    expect(blocks.map((block) => [block.type, block.text])).toEqual([
      ["message", "<script>literal text"],
      ["toolCall", "test\nexecute / completed"],
      ["prompt", "next"],
      ["stderr", "diagnostics"],
    ]);
  });

  it("supports light, dark, and system appearance, mapping retired Paper selections to Light", () => {
    expect(["light", "paper", "dark", "system", null, "invalid"].map(parseTheme)).toEqual([
      "light",
      "light",
      "dark",
      "system",
      "system",
      "system",
    ]);
  });
});

describe("sessionRows", () => {
  const run = (
    id: string,
    startedAt: string,
    extra: Partial<DesktopRun["record"]> = {},
  ): DesktopRun =>
    ({
      record: {
        id,
        agent: "claude",
        status: "finished",
        firstPrompt: "",
        turns: 1,
        base: "abc",
        branch: `code60/${id}`,
        worktree: "/w",
        ownerPid: 1,
        startedAt,
        ...extra,
      },
      agentAlive: false,
    }) as DesktopRun;

  it("orders newest first and formats IDs, branches, and discarded runs", () => {
    const rows = sessionRows([
      run("20260101-aaaaaa", "2026-01-01T00:00:00.000Z", { branch: null, base: null }),
      run("20260102-bbbbbb", "2026-01-02T00:00:00.000Z", {
        status: "timed_out",
        agentPid: 4321,
        discardedAt: "2026-01-03T00:00:00.000Z",
      }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["20260102-bbbbbb", "20260101-aaaaaa"]);
    expect(rows[0]).toMatchObject({
      shortId: "bbbbbb",
      status: "timed_out",
      statusLabel: "Timed out / discarded",
      branch: "code60/20260102-bbbbbb",
      approvals: 0,
      pid: 4321,
    });
    expect(rows[1]).toMatchObject({
      shortId: "aaaaaa",
      branch: null,
      pid: null,
      statusLabel: "Finished",
    });
  });

  it("prefers the live view's status, turns, and pending approvals", () => {
    const live = run("20260101-cccccc", "2026-01-01T00:00:00.000Z");
    live.view = {
      status: "waiting",
      turns: 3,
      pending: [{ id: "x#1" }, { id: "x#2" }],
    } as unknown as NonNullable<DesktopRun["view"]>;
    expect(sessionRows([live])[0]).toMatchObject({
      status: "waiting",
      statusLabel: "Needs approval",
      turns: 3,
      approvals: 2,
    });
  });
});

describe("sessions of every project", () => {
  const run = (id: string, extra: Partial<DesktopRun> = {}): DesktopRun =>
    ({
      record: {
        id,
        agent: "claude",
        status: "finished",
        firstPrompt: "",
        turns: 1,
        base: null,
        branch: null,
        worktree: "/w",
        ownerPid: 1,
        startedAt: `2026-01-0${id.length}T00:00:00.000Z`,
      },
      agentAlive: false,
      ...extra,
    }) as DesktopRun;
  const event = (runId: string) => ({ runId }) as unknown as RunEvent;
  const loaded = { active: false, chatIds: [], workerIds: [] };
  // alpha is stored and loaded, beta loaded but not saved, gamma stored and not loaded.
  const known: KnownProject[] = [
    { id: "stored-a", instanceId: "runtime-a", path: "/repos/alpha", openedAt: "", loaded },
    {
      id: "runtime-b",
      instanceId: "runtime-b",
      unsaved: true,
      path: "/repos/beta",
      openedAt: "",
      loaded,
    },
    { id: "stored-c", path: "/repos/gamma", openedAt: "" },
  ];

  it("lists each loaded project's runs once, named by their project, then Relay's", () => {
    const shown = run("a1", { projectId: "runtime-a" });
    const relay = run("r1", { relay: { cwd: "/repos/gamma" } as NonNullable<DesktopRun["relay"]> });
    const stray = run("x1", {
      relay: { cwd: "/elsewhere/tmp" } as NonNullable<DesktopRun["relay"]>,
    });
    const state = {
      projectViews: {
        "runtime-a": { runs: [run("a1")], events: { a1: [event("a1")] } },
        "runtime-b": { runs: [run("b1")], events: {} },
      },
      events: { r1: [event("r1")] },
      snapshot: { runs: [shown, relay, stray, run("z")], knownProjects: known },
    };
    const all = sessionsView(state, ALL_PROJECTS);
    expect(
      Object.fromEntries(all.rows.map((row) => [row.id, [row.project, row.projectId]])),
    ).toEqual({
      a1: ["alpha", "stored-a"],
      // A loaded project the database does not know yet has no stored ID to filter on.
      b1: ["beta", undefined],
      r1: ["gamma", "stored-c"],
      x1: ["tmp", undefined],
      z: ["", undefined],
    });
    expect(all.events).toEqual({ a1: [event("a1")], r1: [event("r1")] });
    expect(all.projects.map((project) => project.id)).toEqual(["stored-a", "stored-c"]);
    expect(findSessionRun(state, "a1")?.projectId).toBe("runtime-a");
    expect(findSessionRun(state, "r1")).toBe(relay);
    expect(findSessionRun(state, undefined)).toBeUndefined();
    expect(findSessionRun(undefined, "a1")).toBeUndefined();
    // The filter narrows to one project; a filter naming no known project shows them all.
    const gamma = sessionsView(state, "stored-c");
    expect([gamma.filter, gamma.rows.map((row) => row.id)]).toEqual(["stored-c", ["r1"]]);
    const gone = sessionsView(state, "stored-gone");
    expect([gone.filter, gone.rows.length]).toEqual([ALL_PROJECTS, 5]);
    expect(sessionsView(undefined, ALL_PROJECTS)).toEqual({
      projects: [],
      filter: ALL_PROJECTS,
      rows: [],
      events: {},
    });
    // Events and Messages list the same runs, each named by its project.
    const history = historyView(state, "stored-c");
    expect(history).toEqual({
      projects: all.projects,
      filter: "stored-c",
      runs: [{ record: { id: "r1", agent: "claude" }, project: "gamma" }],
    });
    // Every loaded project but the shown one, each run named by the project that holds it.
    const others = otherProjectHistory(
      {
        projectViews: {
          ...state.projectViews,
          "runtime-b": {
            runs: [run("b1"), run("rb", { relay: {} as NonNullable<DesktopRun["relay"]> })],
            events: { b1: [event("b1")] },
            detail: { liveIds: ["b1"] },
          },
        },
      },
      "runtime-a",
    );
    expect(others.runs.map((entry) => [entry.record.id, entry.projectId])).toEqual([
      ["b1", "runtime-b"],
    ]);
    expect([others.liveIds, Object.keys(others.events)]).toEqual([["b1"], ["b1"]]);
    expect(otherProjectHistory(undefined, null)).toEqual({ runs: [], liveIds: [], events: {} });
  });
});

describe("table line settings", () => {
  it("defaults to tonal rows without gridlines", () => {
    const rules = { horizontal: false, vertical: false, heading: false };
    expect(parseTableLines(null)).toEqual(rules);
    expect(parseTableLines("not json")).toEqual(rules);
  });

  it("keeps stored booleans and ignores invalid values", () => {
    expect(parseTableLines('{"horizontal":true,"vertical":true,"heading":true}')).toEqual({
      horizontal: true,
      vertical: true,
      heading: true,
    });
    expect(parseTableLines('{"horizontal":false}')).toEqual({
      horizontal: false,
      vertical: false,
      heading: false,
    });
    expect(parseTableLines('{"horizontal":"no","vertical":1,"heading":0}')).toEqual({
      horizontal: false,
      vertical: false,
      heading: false,
    });
  });
});

describe("fit columns to width", () => {
  it("is off unless stored as true", () => {
    expect([null, "false", "1", "true"].map(parseFitColumns)).toEqual([false, false, false, true]);
  });
});

describe("row density setting", () => {
  it("defaults to low and keeps known densities", () => {
    expect(parseRowDensity(null)).toBe("low");
    expect(parseRowDensity("dense")).toBe("low");
    expect(parseRowDensity("high")).toBe("high");
    expect(parseRowDensity("low")).toBe("low");
  });

  it("gives denser settings shorter rows", () => {
    expect(rowDensities.map((entry) => entry.height)).toEqual([32, 48, 64]);
  });
});

describe("typeface setting", () => {
  it.each([
    ["lexend", "Lexend"],
    ["space-grotesk", "Space Grotesk"],
    ["scientifica", "Scientifica"],
  ] as const)("offers and restores %s independently for every text role", (typeface, label) => {
    expect(typefaces).toContainEqual({ id: typeface, label, family: fontFamily(typeface) });
    expect(parseTypeface(typeface)).toBe(typeface);
    expect(fontFamily(typeface)).toMatch(new RegExp(`^"${label}", -apple-system`));
    for (const weight of [400, 500, 600, 700] as const) {
      const styles = parseTextStyles(
        JSON.stringify(
          Object.fromEntries(textRoles.map(({ id }) => [id, { typeface, weight, size: 18 }])),
        ),
      );
      for (const { id, css } of textRoles) {
        expect(styles[id]).toEqual({ typeface, weight, size: 18 });
        expect(resolveText(styles, id)).toMatchObject({
          family: fontFamily(typeface),
          spacing: "normal",
          weight,
          size: 18,
        });
        expect(textStyleProperties(styles)[`--${css}-font`]).toBe(fontFamily(typeface));
      }
    }
    expect(resolveText(defaultTextStyles, "normalText").family).toBe(fontFamily("ibm-plex-sans"));
  });

  it("defaults to the system font and keeps known typefaces", () => {
    expect(parseTypeface(null)).toBe("system");
    expect(parseTypeface("comic-sans")).toBe("system");
    expect(parseTypeface("d-din")).toBe("d-din");
    expect(parseTypeface("roboto")).toBe("roboto");
    expect(parseTypeface("system")).toBe("system");
  });

  it("falls back to the system font for removed typefaces", () => {
    for (const removed of [
      "fractal-monolith-grotesk",
      "kryon-null-grotesk",
      "quantum-grotesk",
      "ocr-a",
    ]) {
      expect(parseTypeface(removed)).toBe("system");
      expect(
        parseTextStyles(JSON.stringify({ normalText: { typeface: removed } })).normalText,
      ).toEqual({});
    }
  });

  it("maps typefaces to font stacks with fallbacks", () => {
    expect(fontFamily("d-din")).toMatch(/^"D-DIN", -apple-system/);
    expect(fontFamily("computer-modern")).toBe('"CMU Serif", Georgia, serif');
  });

  it("uses normal letter spacing for the bundled typefaces", () => {
    expect(letterSpacing("d-din")).toBe("normal");
    expect(letterSpacing("scientifica")).toBe("normal");
  });
});
