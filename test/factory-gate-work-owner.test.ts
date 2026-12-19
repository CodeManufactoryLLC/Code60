import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { RelayService } from "../src/application/relay-service.js";
import type { FactoryLineSettings, SpecToolResult } from "../src/bridge/index.js";
import {
  type CoreDeps,
  DEFAULT_CONFIG,
  defaultDeps,
  MAIL_SENDER_ID,
  type RunEvent,
} from "../src/core/index.js";
import { factoryLine } from "../src/renderer/plugins/factory/factory-line.js";
import { gateAskWords } from "../src/renderer/plugins/factory/factory-line-gates.js";
import { FakeAgents, FakeGit, FakeProcesses, type FakeSession } from "./fakes.js";
import { verifiedAgents } from "./fixtures/verified-agents.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";

/**
 * A Factory line gate handed to the system, end to end: the line's tick, the writer the gateway
 * attaches, the application host, the spec's Work Owner and its conversation coordinator, with a
 * fake provider whose turns the test ends (REQ-5.1).
 */

const LINE_HEADER = "--- Factory line ---";

let directory: string;
let project: string;
/** The open project's id, as the interface names it. */
let projectId: string;
let controller: ApplicationHost;
let agents: FakeAgents;
/** Minutes the application's clock has been moved on by the test. */
let minutes = 0;
/** Turns whose prompt contains this text hang until the test ends them. */
let hangOn: string | undefined;
/** Spies on every layer of Relay's system lane. */
let relayLane: ReturnType<typeof vi.spyOn>[] = [];
/** The writer the gateway attaches, watched: each request and what the host answered. */
let writer: ReturnType<typeof vi.fn<ApplicationHost["specChatGateRequest"]>>;
/** A condition the delivery chain (with its own short timers) meets within this budget. */
const settled = { timeout: UNIT_CONDITION_WAIT_MS };

beforeEach(async () => {
  directory = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-gate-")));
  project = join(directory, "project");
  await fs.mkdir(project);
  minutes = 0;
  hangOn = undefined;
  agents = new FakeAgents((text) => (hangOn && text.includes(hangOn) ? "hang" : "end_turn"));
  const git = new FakeGit();
  git.repoInfo = async () => ({ topLevel: project, commonDir: join(project, ".git") });
  const processes = new FakeProcesses();
  processes.alive.add(process.pid);
  let second = 0;
  const deps: CoreDeps = {
    agents,
    git,
    fs: defaultDeps().fs,
    ownerPid: process.pid,
    // Real timers, and a clock the test moves on by whole minutes for the gates' periods.
    clock: {
      ...defaultDeps().clock,
      now: () => new Date(Date.UTC(2026, 11, 18) + minutes * 60_000 + second++ * 10),
    },
    processes,
  };
  controller = new ApplicationHost(
    deps,
    {
      HOME: join(directory, "home"),
      PATH: join(directory, "bin"),
      XDG_CONFIG_HOME: join(directory, "config"),
      XDG_STATE_HOME: join(directory, "state"),
    },
    { confirm: async () => true },
    {
      preferences: filePreferences(join(directory, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
    },
  );
  // biome-ignore lint/complexity/useLiteralKeys: Seed a finished onboarding without a production bypass.
  controller["agentSetup"].restore(verifiedAgents(DEFAULT_CONFIG, "claude"));
  await controller.connect(join(directory, "code60.sqlite"), true);
  await controller.providers.setOrchestrationProvider("claude");
  projectId = await controller.open(project);
  // As the gateway starts the mailboxes and attaches the writer (src/gateway/server.ts).
  controller.mailbox.attachReceivers(controller.runs);
  controller.mailbox.start();
  writer = vi.fn((request) => controller.specChatGateRequest(request));
  controller.plugins.attachSpecWriter(writer);
  // Relay's system lane at each layer, whether or not Relay is ready: nothing may reach it.
  relayLane = [
    vi.spyOn(controller.escalation, "brief"),
    // biome-ignore lint/complexity/useLiteralKeys: Watch Relay's system lane without a production accessor.
    vi.spyOn(controller["relay"], "briefRelay"),
    vi.spyOn(RelayService.prototype, "systemBrief"),
  ];
});

afterEach(async () => {
  let briefs: number[] = [];
  try {
    await controller?.shutdown(true);
  } finally {
    // Counted after shutdown, so a late brief is caught too; restored before asserting.
    briefs = relayLane.map((spy) => spy.mock.calls.length);
    for (const spy of relayLane.splice(0)) spy.mockRestore();
    await fs.rm(directory, { recursive: true, force: true });
  }
  expect(briefs).toEqual([0, 0, 0]);
});

/** The identity the Factory page sends with a request. */
function identity() {
  return { projectId, databaseEpoch: controller.snapshot().databaseEpoch as number };
}

/** One tick of the line, as the gateway's Factory loop runs it. */
const tick = () => controller.plugins.factoryTick([project], identity().databaseEpoch);

/** Saves gates on top of the line's current ones, as a person does in the Factory page. */
async function gates(
  changes: Partial<{ [Stage in keyof FactoryLineSettings]: Partial<FactoryLineSettings[Stage]> }>,
) {
  const all = { databaseEpoch: identity().databaseEpoch };
  const line = await controller.plugins.invoke("factory", "line", all);
  const settings = { ...line.settings };
  for (const [stage, gate] of Object.entries(changes) as [keyof FactoryLineSettings, object][])
    settings[stage] = { ...settings[stage], ...gate };
  await controller.plugins.invoke("factory", "saveLine", {
    ...all,
    settings,
    revision: line.revision,
  });
}

const line = () =>
  controller.plugins.invoke("factory", "line", { databaseEpoch: identity().databaseEpoch });

/** A new spec, waiting on Requirements for Design's gate to pull it in. */
async function addSpec(name: string): Promise<string> {
  const saved = await controller.plugins.invoke("tasks", "save", {
    ...identity(),
    name,
    description: "",
    tags: [],
  });
  const task = saved.tasks.find((entry) => entry.name === name);
  if (!task?.specId) throw new Error(`No spec for ${name}`);
  return task.specId;
}

/** A spec tool call in this project, as an agent makes it. */
const specTool = async (name: string, args: unknown) =>
  (await controller.plugins.specTool(name as never, args, {
    project,
    epoch: identity().databaseEpoch,
  })) as SpecToolResult;

/** The project's chat sessions. */
function sessions(): ChatSession[] {
  // biome-ignore lint/complexity/useLiteralKeys: Observe project state without a production accessor.
  return controller["projectHost"].find(project)?.state.conversations.sessions ?? [];
}

const ownerOf = (specId: string) => sessions().find((session) => session.spec?.id === specId);

/** The sender keys of the mail waiting at, or in a turn of, a spec's Work Owner. */
const ownerMail = (specId: string) =>
  controller.mailbox.chats
    .list(`spec:${specId}`, ["waiting", "in_turn"])
    .map((row) => `${row.state} ${row.key ?? row.kind}`);

/**
 * The provider sessions of a chat: those started in its run's worktree. Relay's own session runs in
 * its workspace and can start at any point in a test, so sessions are found by place, not counted.
 */
const providersOf = (owner: ChatSession | undefined) =>
  agents.sessions.filter((session) => session.spec?.cwd === owner?.run?.worktree);

/** The Work Owner's one provider session. */
function providerOf(owner: ChatSession | undefined): FakeSession {
  const started = providersOf(owner);
  expect(started).toHaveLength(1);
  return started[0] as FakeSession;
}

/** Every prompt any provider session got that came from the Factory line. */
const lineTurns = () =>
  agents.sessions.flatMap((session) =>
    session.prompts.filter((text) => text.includes(LINE_HEADER)).map((text) => ({ session, text })),
  );

/** What the host answered each gate request so far: true once the Work Owner took it. */
const answers = () => Promise.all(writer.mock.results.map((result) => result.value));

/** The spec's card on the Factory page, built from the same reads the page makes. */
async function card(specId: string) {
  const databaseEpoch = identity().databaseEpoch;
  const tasks = await controller.plugins.invoke("tasks", "listAll", { databaseEpoch });
  const { specs } = await controller.plugins.invoke("specs", "listAll", { databaseEpoch });
  const known = controller.snapshot().knownProjects ?? [];
  const groups = factoryLine(
    tasks,
    known.map((entry) => ({ id: entry.id, path: entry.path, active: false, loaded: true })),
    { specs: new Map(specs.map((spec) => [spec.id, spec])), asked: (await line()).asked },
  );
  return groups.flatMap((group) => group.rows).find((row) => row.specId === specId);
}

/** Starts the spec's Work Owner, as New chat on a spec does, and waits until it is ready. */
async function startOwner(specId: string): Promise<{ owner: ChatSession; provider: FakeSession }> {
  await controller.chats.orchestrationChatAction({
    type: "new",
    projectId: identity().projectId,
    spec: { id: specId },
  });
  await vi.waitFor(() => expect(ownerOf(specId)?.run?.status).toBe("idle"), settled);
  const owner = ownerOf(specId) as ChatSession;
  return { owner, provider: providerOf(owner) };
}

describe("A system gate's request goes to the spec's Work Owner, never Relay", () => {
  it("starts a missing Work Owner and gives it an automatic Factory line turn, asked once per revision", async () => {
    const specId = await addSpec("Inbox alerts");
    expect(ownerOf(specId)).toBeUndefined();
    await gates({ design: { control: "system", everyMinutes: 1 } });
    await tick();
    // The spec had no Work Owner: one was started, and its turn is the line's request.
    const owner = ownerOf(specId);
    expect(owner).toBeDefined();
    await vi.waitFor(() => expect(lineTurns()).toHaveLength(1), settled);
    const [turn] = lineTurns();
    expect(turn?.session).toBe(providerOf(owner));
    expect(turn?.text).toContain("The Factory line's Design gate sent this request by itself");
    expect(turn?.text).toContain(`Write the requirements for spec ${specId}`);
    await vi.waitFor(() => expect(owner?.run?.status).toBe("idle"), settled);
    // One ask per revision is recorded, and the card says the gate waits for a change.
    const { revision } = (await specTool("code60_read_spec", { specId })).spec;
    const asked = (await line()).asked;
    expect(asked).toEqual([
      { specId, revision, step: "requirements", stage: "design", at: expect.any(String) },
    ]);
    await expect(answers()).resolves.toEqual([true]);
    const held = (await card(specId))?.asked;
    expect(held).toMatchObject({ revision, step: "requirements", stage: "design" });
    expect(held && gateAskWords(held).text).toBe("Waits for a change");
    // The Work Owner's turn wrote nothing: later ticks ask nothing more of it.
    for (let more = 0; more < 5; more++) {
      minutes += 2;
      await tick();
    }
    expect(writer).toHaveBeenCalledOnce();
    expect(lineTurns()).toHaveLength(1);
    // A change to the spec lets the gate ask again, once.
    const spec = (await specTool("code60_read_spec", { specId })).spec;
    await specTool("code60_update_spec", {
      specId,
      revision: spec.revision,
      intent: "Show every waiting run in one inbox, newest first.",
    });
    // The changed spec no longer waits for a change.
    expect((await card(specId))?.asked).toBeUndefined();
    minutes += 2;
    await tick();
    await vi.waitFor(() => expect(lineTurns()).toHaveLength(2), settled);
    const changed = (await specTool("code60_read_spec", { specId })).spec.revision;
    expect(changed).toBeGreaterThan(revision);
    expect((await line()).asked).toEqual([
      { specId, revision: changed, step: "requirements", stage: "design", at: expect.any(String) },
    ]);
    expect((await card(specId))?.asked).toMatchObject({ revision: changed });
    minutes += 2;
    await tick();
    expect(writer).toHaveBeenCalledTimes(2);
    expect(lineTurns()).toHaveLength(2);
    expect(sessions().filter((session) => session.spec?.id === specId)).toHaveLength(1);
  });

  it("reopens a closed Work Owner rather than starting another", async () => {
    const specId = await addSpec("Inbox alerts");
    const { owner, provider } = await startOwner(specId);
    await controller.chats.orchestrationChatAction({
      type: "archive",
      id: owner.run?.id as string,
    });
    expect(ownerOf(specId)?.archived).toBe(true);
    await gates({ design: { control: "system" } });
    await tick();
    expect(owner.archived).toBe(false);
    expect(sessions().filter((session) => session.spec?.id === specId)).toEqual([owner]);
    await vi.waitFor(() => expect(lineTurns()).toHaveLength(1), settled);
    expect(lineTurns()[0]?.session).toBe(provider);
    // Archiving kept the session running, so no provider session was started for it.
    expect(providersOf(owner)).toEqual([provider]);
  });

  it("waits behind a busy Work Owner's turn without interrupting it", async () => {
    const specId = await addSpec("Inbox alerts");
    const { owner, provider } = await startOwner(specId);
    hangOn = "Keep working on the inbox";
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: owner.run?.id as string,
      text: "Keep working on the inbox",
    });
    await vi.waitFor(() => expect(provider.turnActive).toBe(true), settled);
    await gates({ design: { control: "system" } });
    await tick();
    // Queued for the next free turn: the running turn was neither prompted into nor cancelled (a
    // fake provider session also refuses a prompt while its turn runs).
    expect(lineTurns()).toEqual([]);
    expect(provider.cancels).toBe(0);
    expect(ownerMail(specId)).toEqual([expect.stringMatching(`^waiting gate:${specId}:design:`)]);
    // The line still recorded its one ask: the request is the Work Owner's to take.
    expect((await line()).asked).toHaveLength(1);
    await expect(answers()).resolves.toEqual([true]);
    const prompts: RunEvent[] = [];
    const unsubscribe = owner.chat?.onEvent((event) => {
      if (event.type === "prompt") prompts.push(event);
    });
    const before = provider.prompts.length;
    expect(provider.prompts.at(-1)).toContain("Keep working on the inbox");
    provider.endTurn("end_turn");
    await vi.waitFor(() => expect(lineTurns()).toHaveLength(1), settled);
    expect(lineTurns()[0]?.session).toBe(provider);
    await vi.waitFor(() => expect(ownerMail(specId)).toEqual([]), settled);
    // The chat shows the turn as the Factory line's (delivered by the spec's mailbox, with the
    // route's own text and sender, REQ-2.3), not a person's message nor a mail batch.
    await vi.waitFor(() => expect(prompts.length).toBeGreaterThan(0), settled);
    expect(prompts.at(-1)).toMatchObject({
      origin: "automatic",
      message: { from: { kind: "system", role: "line" } },
    });
    const sent = prompts.at(-1) as Extract<RunEvent, { type: "prompt" }> | undefined;
    const parts = sent?.message?.parts.map((part) => part.promptId) ?? [];
    expect(parts).toContain("spec.gate-request");
    expect(parts).not.toContain("mailbox.batch");
    expect(sent?.message?.from).not.toHaveProperty("id", MAIL_SENDER_ID);
    expect(sent?.text).toMatch(/^--- Factory line ---/);
    unsubscribe?.();
    // The line's request is a turn of its own, after the person's turn ended.
    const at = provider.prompts.findIndex((text) => text.includes(LINE_HEADER));
    expect(at).toBeGreaterThanOrEqual(before);
  });

  it("drops the request when the step was written before the Work Owner's turn came", async () => {
    const specId = await addSpec("Inbox alerts");
    const { owner, provider } = await startOwner(specId);
    hangOn = "Keep working on the inbox";
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: owner.run?.id as string,
      text: "Keep working on the inbox",
    });
    await vi.waitFor(() => expect(provider.turnActive).toBe(true), settled);
    await gates({ design: { control: "system" } });
    await tick();
    expect(ownerMail(specId)).toEqual([expect.stringMatching(`^waiting gate:${specId}:design:`)]);
    // The running turn writes the requirements itself.
    const spec = (await specTool("code60_read_spec", { specId })).spec;
    await specTool("code60_update_spec", {
      specId,
      revision: spec.revision,
      requirements: [
        {
          id: "REQ-1.1",
          title: "List waiting runs",
          section: "Inbox",
          text: "When a run waits, the app shall list it.",
        },
      ],
    });
    const prompts = provider.prompts.length;
    const asked = (await line()).asked;
    provider.endTurn("end_turn");
    // The mailbox empties only once the request was delivered or withdrawn.
    await vi.waitFor(() => expect(ownerMail(specId)).toEqual([]), settled);
    expect(provider.prompts).toHaveLength(prompts);
    expect(lineTurns()).toEqual([]);
    expect((await line()).asked).toEqual(asked);
  });

  it("drops the request when the gate went back to a person before the Work Owner's turn came", async () => {
    const specId = await addSpec("Inbox alerts");
    const { owner, provider } = await startOwner(specId);
    hangOn = "Keep working on the inbox";
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: owner.run?.id as string,
      text: "Keep working on the inbox",
    });
    await vi.waitFor(() => expect(provider.turnActive).toBe(true), settled);
    await gates({ design: { control: "system" } });
    await tick();
    expect(ownerMail(specId)).toEqual([expect.stringMatching(`^waiting gate:${specId}:design:`)]);
    await gates({ design: { control: "human" } });
    const prompts = provider.prompts.length;
    const asked = (await line()).asked;
    provider.endTurn("end_turn");
    // The mailbox empties only once the request was delivered or withdrawn.
    await vi.waitFor(() => expect(ownerMail(specId)).toEqual([]), settled);
    expect(provider.prompts).toHaveLength(prompts);
    expect(lineTurns()).toEqual([]);
    expect((await line()).asked).toEqual(asked);
  });

  it("records no ask, and asks again later, when the project closed before its Work Owner was reached", async () => {
    const specId = await addSpec("Inbox alerts");
    await gates({ design: { control: "system", everyMinutes: 1 } });
    // The project unloads between the Factory loop reading the open projects and the gate's
    // request reaching the host: no Work Owner can take it here.
    const epoch = identity().databaseEpoch;
    await controller.unloadProject(projectId);
    await controller.plugins.factoryTick([project], epoch);
    // The gate did ask, and the host answered that nobody took the request.
    expect(writer).toHaveBeenCalledOnce();
    await expect(answers()).resolves.toEqual([false]);
    expect(ownerOf(specId)).toBeUndefined();
    expect(lineTurns()).toEqual([]);
    expect((await line()).asked).toEqual([]);
    expect((await line()).pulledAt.design).toBeUndefined();
    // Open again, the next period's tick asks, and starts the Work Owner.
    projectId = await controller.open(project);
    minutes += 2;
    await tick();
    await expect(answers()).resolves.toEqual([false, true]);
    await vi.waitFor(() => expect(lineTurns()).toHaveLength(1), settled);
    expect(ownerOf(specId)).toBeDefined();
    expect(lineTurns()[0]?.session).toBe(providerOf(ownerOf(specId)));
    expect((await line()).asked).toHaveLength(1);
  });
});
