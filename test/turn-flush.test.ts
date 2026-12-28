import * as fs from "node:fs/promises";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { DEFAULT_PERMISSIONS } from "../src/core/config.js";
import type { CoreDeps } from "../src/core/index.js";
import { createOrchestrator, type OrchestratorOptions } from "../src/core/orchestrator.js";
import { createRecordStore, privateRecordFs, type RecordStore } from "../src/core/records.js";
import type { RunEvent, RunRecord } from "../src/core/types.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { runningAdapter } from "../src/platform/host.js";
import { flushPrivateWrites, PRIVATE_FILE_MODE, writePrivateFile } from "../src/platform/index.js";
import {
  FakeAgents,
  FakeClock,
  FakeGit,
  FakeProcesses,
  flush,
  MemoryStore,
  type TurnScript,
} from "./fakes.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";

const MIN = 60_000;
/** How long a condition on real files may take to come true. */
const WAIT = { timeout: UNIT_CONDITION_WAIT_MS };

/** A store that notes, in order, what a run wrote and when it asked for the turn flush. */
class FlushingStore extends MemoryStore {
  readonly log: string[] = [];
  failure: Error | undefined;
  override async save(record: RunRecord) {
    this.log.push(`save:${record.status}`);
    await super.save(record);
  }
  override async appendEvent(event: RunEvent) {
    if (event.type === "turnEnd" || event.type === "prompt") this.log.push(event.type);
    await super.appendEvent(event);
  }
  async flush(id: string) {
    this.log.push(`flush:${id}`);
    if (this.failure) throw this.failure;
  }
  flushes() {
    return this.log.filter((entry) => entry.startsWith("flush")).length;
  }
}

async function setup(
  options: Partial<OrchestratorOptions> & { script?: TurnScript; store?: RecordStore } = {},
) {
  const clock = new FakeClock();
  const agents = new FakeAgents(options.script);
  const store = options.store ?? new FlushingStore();
  const warnings: string[] = [];
  let n = 0;
  const orch = await createOrchestrator(
    {
      agents,
      git: new FakeGit(),
      store,
      clock,
      processes: new FakeProcesses(),
      ownerPid: 42,
      newRunId: () => `r${++n}`,
    },
    {
      mode: "headless",
      prompt: "do the thing",
      agents: [{ name: "claude", config: { command: ["agent", "--acp"] } }],
      base: "c0ffee",
      repoDir: "/repo",
      worktreeRoot: "/repo.worktrees",
      turnTimeoutMs: 30 * MIN,
      maxParallel: 4,
      policy: DEFAULT_PERMISSIONS,
      ...options,
    },
  );
  orch.onWarning((message) => warnings.push(message));
  return { clock, agents, store: store as FlushingStore, orch, warnings };
}

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("the flush at the end of a turn (#1162)", () => {
  it("flushes once when an interactive turn ends, after everything the turn wrote", async () => {
    const { orch, agents, store } = await setup({ mode: "interactive", script: () => "hang" });
    orch.start();
    await flush();
    // The turn is running: its prompt and status are written, and nothing is flushed.
    expect(store.log).toContain("prompt");
    expect(store.flushes()).toBe(0);
    for (let n = 0; n < 50; n++) agents.sessions[0]?.update({ type: "message", text: `${n}` });
    await flush();
    expect(store.flushes()).toBe(0);

    agents.sessions[0]?.endTurn("end_turn");
    await flush();
    expect(store.log.slice(-3)).toEqual(["turnEnd", "save:idle", "flush:r1"]);
    expect(store.flushes()).toBe(1);

    // The next turn flushes once more, at its own end.
    orch.reply("r1", "follow up");
    await flush();
    expect(store.flushes()).toBe(1);
    agents.sessions[0]?.endTurn("end_turn");
    await flush();
    expect(store.log.slice(-3)).toEqual(["turnEnd", "save:idle", "flush:r1"]);
    expect(store.flushes()).toBe(2);
    await orch.shutdown();
  });

  it("flushes before a headless run reports that it finished", async () => {
    const { orch, store } = await setup();
    orch.start();
    await orch.done;
    expect(store.log.slice(-2)).toEqual(["save:finished", "flush:r1"]);
    expect(store.flushes()).toBe(1);
  });

  it("flushes after each turn of a run that continues automatically", async () => {
    let turns = 0;
    const { orch, store } = await setup({
      script: () => (++turns < 3 ? "max_tokens" : "end_turn"),
    });
    orch.start();
    await orch.done;
    expect(store.log.filter((entry) => entry === "turnEnd" || entry.startsWith("flush"))).toEqual([
      "turnEnd",
      "flush:r1",
      "turnEnd",
      "flush:r1",
      "turnEnd",
      "flush:r1",
    ]);
  });

  it.each([
    ["an error", "failed"],
    ["a timeout", "timed_out"],
    ["Stop", "cancelled"],
    ["a shutdown", "cancelled"],
  ])("flushes once when the turn ends by %s", async (how, status) => {
    const { orch, agents, clock, store } = await setup({
      script: () => (how === "an error" ? new Error("Transport failure") : "hang"),
    });
    orch.start();
    await flush();
    if (how !== "an error") expect(store.flushes()).toBe(0);
    if (how === "a timeout") await clock.advance(30 * MIN);
    if (how === "Stop") expect(orch.cancelTurn("r1")).toBe(true);
    if (how === "a shutdown") await orch.shutdown();
    await orch.done;
    expect(orch.runs()[0]?.status).toBe(status);
    expect(store.log.slice(-2)).toEqual([`save:${status}`, "flush:r1"]);
    expect(store.flushes()).toBe(1);
    expect(agents.sessions).toHaveLength(1);
  });

  it("flushes when an interactive turn is stopped and the chat stays open", async () => {
    const { orch, agents, store } = await setup({ mode: "interactive", script: () => "hang" });
    orch.start();
    await flush();
    expect(orch.cancelTurn("r1")).toBe(true);
    await flush();
    expect(orch.runs()[0]?.status).toBe("idle");
    expect(agents.sessions[0]?.cancels).toBe(1);
    expect(store.log.slice(-2)).toEqual(["save:idle", "flush:r1"]);
    expect(store.flushes()).toBe(1);
    await orch.shutdown();
  });

  it("flushes when a run pauses at the end of its turn", async () => {
    const { orch, agents, store } = await setup({ mode: "interactive", script: () => "hang" });
    orch.start();
    await flush();
    const pausing = orch.pause("r1", { at: "turnEnd" });
    agents.sessions[0]?.endTurn("end_turn");
    await pausing;
    await flush();
    expect(orch.runs()[0]?.status).toBe("paused");
    expect(store.log.at(-1)).toBe("flush:r1");
    expect(store.flushes()).toBe(1);
    await orch.shutdown();
  });

  it("flushes before a run that paused during a shutdown is reported over", async () => {
    const { orch, agents, store } = await setup({ mode: "interactive", script: () => "hang" });
    orch.start();
    await flush();
    const session = agents.sessions[0];
    if (!session) throw new Error("Missing session");
    // The agent takes a moment to stop, so the shutdown arrives while the pause is in progress.
    let release = () => {};
    const stopped = new Promise<void>((done) => {
      release = done;
    });
    const stop = session.stop.bind(session);
    vi.spyOn(session, "stop").mockImplementation(async (grace) => {
      await stopped;
      await stop(grace);
    });
    const pausing = orch.pause("r1", { at: "now" });
    await flush();
    const stopping = orch.shutdown();
    await flush();
    expect(store.flushes()).toBe(0);
    release();
    await Promise.all([pausing, stopping, orch.done]);
    expect(orch.runs()[0]?.status).toBe("paused");
    expect(store.log.slice(-2)).toEqual(["save:paused", "flush:r1"]);
    expect(store.flushes()).toBe(1);
  });

  it("keeps the turn's result when the flush fails, and warns once", async () => {
    const { orch, agents, store, warnings } = await setup({
      mode: "interactive",
      script: () => "hang",
    });
    store.failure = new Error("input/output error");
    orch.start();
    await flush();
    for (let turn = 1; turn <= 2; turn++) {
      if (turn > 1) orch.reply("r1", "again");
      await flush();
      agents.sessions[0]?.endTurn("end_turn");
      await flush();
      expect(orch.runs()[0]).toMatchObject({ status: "idle", lastOutcome: "finished" });
      expect(store.events.filter((event) => event.type === "turnEnd")).toHaveLength(turn);
    }
    expect(store.flushes()).toBe(2);
    expect(warnings).toEqual(["could not flush the records of run r1 to disk: input/output error"]);
    await orch.shutdown();
  });

  it("flushes a long turn's real files once each: 500 events cost three file flushes", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "code60-turn-flush-")));
    directories.push(root);
    await flushPrivateWrites();
    const file = vi.spyOn(runningAdapter(), "syncFile");
    const directory = vi.spyOn(runningAdapter(), "syncDirectory");
    const runs = join(root, "runs");
    const real = createRecordStore(privateRecordFs(), runs);
    const { orch, agents } = await setup({
      mode: "interactive",
      script: () => "hang",
      store: real,
    });
    orch.start();
    // Real files are written behind the run, so the turn starts a little later.
    await vi.waitFor(() => expect(orch.runs()[0]?.status).toBe("running"), WAIT);
    await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(1), WAIT);
    const session = agents.sessions[0];
    for (let n = 0; n < 500; n++) {
      session?.update({
        type: "toolCall",
        toolCallId: `t${n}`,
        title: "Read",
        kind: "read",
        status: "completed",
      });
      if (n % 50 === 0) await flush();
    }
    await vi.waitFor(
      async () =>
        expect(
          (await real.readEvents("r1")).filter((event) => event.type === "toolCall"),
        ).toHaveLength(500),
      WAIT,
    );
    const run = join(runs, "r1");
    const blobs = join(runs, "_blobs");
    // Only this test's own files: nothing else that flushes on this machine is counted.
    const flushed = (spy: typeof file | typeof directory) =>
      spy.mock.calls
        .map(([path]) => path)
        .filter((path) => path.startsWith(root))
        .map((path) => (path.startsWith(blobs) ? "blob" : path))
        .sort();
    expect(flushed(file)).toEqual([]);
    expect(flushed(directory)).toEqual([]);

    session?.endTurn("end_turn");
    // The turn wrote its events, its record and the prompt's delivered text: three files.
    const files = [join(run, "events.jsonl"), join(run, "run.json"), "blob"];
    await vi.waitFor(() => expect(flushed(file)).toEqual(files), WAIT);
    // Folders: the run's and the text's (new names), and each one's parent (a new folder's name).
    await vi.waitFor(
      () => expect(flushed(directory)).toEqual(["blob", "blob", runs, run].sort()),
      WAIT,
    );
    expect(orch.runs()[0]?.status).toBe("idle");

    // A second turn flushes the same three files once more, and no parent folder a second time.
    file.mockClear();
    directory.mockClear();
    orch.reply("r1", "do the thing");
    await vi.waitFor(() => expect(session?.prompts).toHaveLength(2), WAIT);
    for (let n = 0; n < 100; n++) session?.update({ type: "message", text: `${n} ` });
    expect(flushed(file)).toEqual([]);
    session?.endTurn("end_turn");
    // The same prompt is the same delivered text, already kept: only the run's two files.
    await vi.waitFor(() => expect(flushed(file)).toEqual(files.slice(0, 2)), WAIT);
    await vi.waitFor(() => expect(flushed(directory)).toEqual([run]), WAIT);
    await orch.shutdown();
  });
});

describe("the flush at a clean quit (#1162)", () => {
  async function host() {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-quit-flush-")));
    directories.push(dir);
    const controller = new ApplicationHost(
      {
        agents: new FakeAgents(),
        fs: fs as unknown as CoreDeps["fs"],
        git: new FakeGit(),
        clock: new FakeClock(),
        processes: new FakeProcesses(),
        ownerPid: process.pid,
      },
      { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
      { confirm: async () => true },
      {
        mcpGateway: createMcpGateway,
        preferences: filePreferences(join(dir, "state", "desktop.json")),
        openDatabase: openProjectDatabase,
      },
    );
    await controller.restore();
    // A chat renamed between turns: written, and waiting for the next flush.
    const file = join(dir, "chat.json");
    await writePrivateFile(file, "{}", { mode: PRIVATE_FILE_MODE, flag: "wx", durable: true });
    return { controller, dir, file };
  }

  it("flushes what was written since the last turn ended, once", async () => {
    await flushPrivateWrites();
    const { controller, dir, file } = await host();
    const synced = vi.spyOn(runningAdapter(), "syncFile");
    const directory = vi.spyOn(runningAdapter(), "syncDirectory");
    await controller.shutdown();
    // Only what lies under this test's own folder is counted.
    const own = (spy: typeof synced | typeof directory) =>
      spy.mock.calls.map(([path]) => path).filter((path) => path.startsWith(dir));
    expect(own(synced)).toEqual([file]);
    expect(own(directory)).toContain(dir);
  });

  it("still quits when the flush fails, with one warning", async () => {
    await flushPrivateWrites();
    const { controller } = await host();
    vi.spyOn(runningAdapter(), "syncFile").mockRejectedValue(new Error("input/output error"));
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    await expect(controller.shutdown()).resolves.toBeUndefined();
    const flushWarnings = warn.mock.calls.filter(([text]) => String(text).includes("flushed"));
    expect(flushWarnings).toHaveLength(1);
    expect(String(flushWarnings[0]?.[0])).toContain(`the first '`);
    expect(String(flushWarnings[0]?.[0])).toContain("input/output error");
  });
});
