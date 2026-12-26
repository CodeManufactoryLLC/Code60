import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { intervalMinutes } from "../src/application/application-agents.js";
import { savedProvider } from "../src/application/relay-store.js";
import type { CustomAgent } from "../src/bridge/index.js";
import type { ModeChange, SessionState } from "../src/contracts/index.js";
import { code60Paths } from "../src/platform/index.js";
import { type AssistantHost, assistantHost, wait } from "./support/assistant-host.js";

// Pausing, resuming, deleting and the provider, model and check-ins of an assistant, as the
// person does them from its menu and form.

const goal = { statement: "No bug report waits a day", everyMinutes: 60, onlyIfChanged: true };
let h: AssistantHost;
beforeEach(async () => {
  h = await assistantHost();
});
afterEach(() => h.close());

async function add(extra: Record<string, unknown> = {}): Promise<CustomAgent> {
  const { agent, problem } = await h.host.manage({
    ...{ type: "create", name: "Bug Tracker", instructions: "Watch the bug reports." },
    ...{ campaign: h.campaign, goal },
    ...extra,
  });
  expect(problem).toBeUndefined();
  if (!agent) throw new Error("Missing the assistant");
  return agent;
}
const own = async (id: string) =>
  (await h.hub.list()).filter(({ owner }) => owner.kind === "assistant" && owner.id === id);
const read = (id: string) => h.host.manage({ type: "read", id });

it("reads intervals as the schedules word them", () => {
  expect(intervalMinutes("every 15 minutes")).toBe(15);
  expect(intervalMinutes("every 1 hour")).toBe(60);
  expect(intervalMinutes("every 2 days")).toBe(2_880);
  expect(intervalMinutes("daily at 09:00 UTC")).toBeUndefined();
});

it("pauses one after the person confirms: no messages, no schedules, until resumed", async () => {
  const agent = await add();
  h.page.answer = false;
  await h.host.manage({ type: "pause", id: agent.id, revision: agent.revision });
  expect(h.asked.at(-1)).toMatchObject({ presentation: "pause-assistant" });
  expect(h.asked.at(-1)?.detail).toContain("Pause Bug Tracker?");
  expect((await read(agent.id)).agent?.paused).toBeUndefined();

  h.page.answer = true;
  const paused = (await h.host.manage({ type: "pause", id: agent.id, revision: agent.revision }))
    .agent!;
  expect(paused.paused?.schedules).toHaveLength(1);
  expect(await own(agent.id)).toMatchObject([{ paused: true }]);
  expect(await h.host.mailTarget(`assistant:${agent.id}`)).toEqual({
    unreachable: "The assistant is paused",
  });
  // Its check-in comes due and nothing opens it.
  h.later(120);
  await h.scheduler.tick();
  expect(h.agents.sessions).toHaveLength(1);
  // The person may still open it to read it, but not send it anything.
  const chat = await h.open(agent.id);
  expect(() => h.host.action({ type: "send", id: chat, text: "Hi" })).toThrow(/paused/);
  await expect(
    h.host.manage({ type: "pause", id: agent.id, revision: paused.revision }),
  ).rejects.toThrow(/already paused/);

  const resumed = (await h.host.manage({ type: "resume", id: agent.id, revision: paused.revision }))
    .agent!;
  expect(h.asked.at(-1)).toMatchObject({ presentation: "resume-assistant" });
  expect(resumed.paused).toBeUndefined();
  expect(await own(agent.id)).toMatchObject([{ paused: false }]);
  await expect(
    h.host.manage({ type: "resume", id: agent.id, revision: resumed.revision }),
  ).rejects.toThrow(/not paused/);
});

it("leaves a schedule the person paused before off when the assistant resumes", async () => {
  const agent = await add();
  const [checkIn] = await own(agent.id);
  await h.hub.setEnabled(checkIn!.scheduleId, false);
  const paused = (await h.host.manage({ type: "pause", id: agent.id, revision: agent.revision }))
    .agent!;
  expect(paused.paused?.schedules).toEqual([]);
  await h.host.manage({ type: "resume", id: agent.id, revision: paused.revision });
  expect(await own(agent.id)).toMatchObject([{ paused: true }]);
});

it("deletes a busy one for good: its turn stops first, then its history and schedules go", async () => {
  const agent = await add();
  h.agents.script = () => "hang";
  const chat = await h.open(agent.id);
  await h.host.action({ type: "send", id: chat, text: "Work on it" });
  await vi.waitFor(() => expect(h.agents.sessions[1]?.turnActive).toBe(true), wait);
  h.page.answer = false;
  await h.host.manage({ type: "delete", id: agent.id, revision: agent.revision });
  expect(h.asked.at(-1)).toMatchObject({ presentation: "delete-assistant" });
  expect(h.asked.at(-1)?.detail).toContain("It is working now");
  expect(h.agents.sessions[1]?.turnActive).toBe(true);

  h.page.answer = true;
  const result = await h.host.manage({ type: "delete", id: agent.id, revision: agent.revision });
  expect(result).toEqual({ deleted: true });
  expect(h.agents.sessions[1]?.stops.length).toBeGreaterThan(0);
  expect(h.host.summaries().map(({ id }) => id)).not.toContain(agent.id);
  expect(await own(agent.id)).toEqual([]);
  expect(await h.host.mailTarget(`assistant:${agent.id}`)).toBe("gone");
});

it("sets the provider, model and check-ins from the form, and reads them back", async () => {
  const agent = await add({ provider: "codex", model: "gpt-5" });
  expect(agent.model).toBe("gpt-5");
  const root = join(code60Paths(h.env).customAgents, agent.id);
  expect(await savedProvider(root)).toBe("codex");
  expect(await read(agent.id)).toMatchObject({ provider: "codex", schedule: goal });

  const edited = await h.host.manage({
    ...{ type: "edit", id: agent.id, revision: agent.revision },
    ...{ name: "Bug Tracker", instructions: "Watch the bug reports." },
    schedule: { ...goal, everyMinutes: 30 },
  });
  // A provider and model left out of the form are the defaults again.
  expect(edited.agent?.model).toBeUndefined();
  expect(await savedProvider(root)).toBeUndefined();
  expect((await read(agent.id)).schedule).toEqual({ ...goal, everyMinutes: 30 });
  expect(await own(agent.id)).toHaveLength(1);

  await h.host.manage({
    ...{ type: "edit", id: agent.id, revision: edited.agent!.revision },
    ...{ name: "Bug Tracker", instructions: "Watch the bug reports." },
    schedule: null,
  });
  expect(await own(agent.id)).toEqual([]);
  expect((await read(agent.id)).schedule).toBeUndefined();
});

it("starts its session on its own model when its provider offers it", async () => {
  const state = (): SessionState => ({
    model: null,
    modes: null,
    usage: null,
    settings: {
      confirmed: true,
      reportedAt: "2026-12-26T00:00:00.000Z",
      controls: [
        {
          id: "model",
          category: "model",
          name: "Model",
          currentValue: "m1",
          options: [
            { value: "m1", name: "One" },
            { value: "m2", name: "Two" },
          ],
        },
      ],
    },
  });
  const changes: ModeChange[] = [];
  const start = h.agents.start.bind(h.agents);
  h.agents.start = async (spec, signal) => {
    const session = await start(spec, signal);
    const current = state();
    return Object.assign(session, {
      sessionState: current,
      setMode: async (change: ModeChange) => {
        changes.push(change);
        const control = current.settings?.controls.find((c) => c.id === change.configId);
        if (control) control.currentValue = change.value;
        h.agents.sessions.at(-1)?.update({ type: "sessionState", state: structuredClone(current) });
      },
    });
  };
  const agent = await add({ model: "m2", goal: undefined });
  await h.open(agent.id);
  await vi.waitFor(
    () => expect(changes).toEqual([{ source: "config", configId: "model", value: "m2" }]),
    wait,
  );
  const other = await add({ name: "Other", model: "m9", goal: undefined });
  await h.open(other.id);
  expect(changes).toHaveLength(1);
});
