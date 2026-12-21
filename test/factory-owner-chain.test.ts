import { afterEach, expect, it, vi } from "vitest";
import { DebuggerService } from "../src/application/debugger.js";
import {
  attentionItemId,
  type EscalationItem,
  type EscalationRecord,
  EscalationRouter,
  type FactoryEscalationTask,
  factoryEscalationSource,
  type OwnerQueues,
  ownerDelivery,
} from "../src/application/escalation-router.js";
import {
  collectFactoryIncidents,
  factoryChainItems,
  factoryChainStep,
  INCIDENT_ORIGINS,
  joinFactoryChain,
} from "../src/application/incident-sources.js";
import { DEBUG_LIMITS } from "../src/bridge/index.js";
import { ESCALATION_LIMITS, type Escalation, type Reachability } from "../src/core/escalation.js";
import { ladderViolations } from "../src/debugger/index.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { createHermeticEnvironment, type HermeticEnvironment } from "./support/hermetic-env.js";
import { waitForCondition } from "./support/poll.js";

/**
 * A Factory build's waiting question from its Work Owner to Relay to the person, with the real
 * escalation router and the real Supervisor joined the way the gateway joins them (REQ-5.1,
 * REQ-5.2, REQ-9.1).
 */
const PROJECT_ID = "01900000-0000-4000-8000-000000000001";
const SPEC_ID = "0b6f1c2e-6f4a-4d4e-9a51-0c1a2b3c4d5e";
const SPEC = `spec:${SPEC_ID}` as const;
const WORKFLOW = "wf-1";
const ITEM = `${WORKFLOW}:q1`;
const STOPPED_AT = "2026-12-18T09:59:00.000Z";
const STOP = attentionItemId(SPEC_ID, STOPPED_AT);
const MINUTE = 60_000;

const environments: HermeticEnvironment[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const environment of environments.splice(0)) await environment.cleanup();
});

/**
 * `stop` puts the spec in Needs attention instead of giving its build a question; `routed: false`
 * leaves that stop out of the router's sources, as for a task the router does not follow.
 */
async function harness(
  workOwner: Reachability = "reachable",
  {
    stop = false,
    routed = true,
    reports = true,
  }: { stop?: boolean; routed?: boolean; reports?: boolean } = {},
) {
  const environment = await createHermeticEnvironment({ tools: [] });
  environments.push(environment);
  let now = Date.parse("2026-12-18T10:00:00.000Z");
  const question: EscalationItem = {
    kind: "question",
    itemId: ITEM,
    owner: SPEC,
    repository: "/repo",
    question: {
      workflowId: WORKFLOW,
      workflow: "Build",
      questionId: "q1",
      task: "Task",
      question: "Which?",
    },
  };
  // The build's workflow: its open question and the escalation saved on its record.
  const build: { items: EscalationItem[]; saved: Escalation[] } = {
    items: stop ? [] : [question],
    saved: [],
  };
  // The Factory's tasks: the spec's, in Needs attention when `stop` is set.
  const tasks: FactoryEscalationTask[] = stop
    ? [
        {
          project: "/repo",
          taskId: "t1",
          specId: SPEC_ID,
          attention: { stage: "Build", note: "The build failed.", since: STOPPED_AT },
        },
      ]
    : [];
  const relay = { ready: true, busy: false };
  const briefs: string[] = [];
  const service = new DebuggerService({
    env: environment.env,
    now: () => new Date(now),
    schedule: () => () => {},
    runHealthCheck: async () => {
      throw new Error("Not used.");
    },
    inspectHeartbeat: async () => {
      throw new Error("Not used.");
    },
    relay: {
      ready: () => relay.ready,
      busy: () => relay.busy,
      // As Relay's mailbox does: re-check the cases, deliver, then count the brief.
      brief: async (text, caseIds) => {
        if (!service.briefCaseOpen(caseIds)) return false;
        briefs.push(text);
        await service.briefCounted(caseIds);
        return true;
      },
    },
    ownerChainEnded: () =>
      new Set(
        chain()
          .filter((item) => item.holder === null)
          .map((item) => item.specId),
      ),
  });
  const chat = vi.fn<OwnerQueues["chat"]>(async () => workOwner);
  const note = vi.fn<OwnerQueues["attention"]>(async () => workOwner);
  const router = new EscalationRouter(
    [
      {
        records: (): EscalationRecord[] => [
          { recordId: WORKFLOW, items: build.items, saved: build.saved },
        ],
        save: (_id, escalations) => {
          build.saved = structuredClone([...escalations]);
        },
      },
      factoryEscalationSource({
        tasks: () => (routed ? tasks : []),
        save: async (_project, taskId, escalation) => {
          const task = tasks.find((entry) => entry.taskId === taskId);
          if (!task) return;
          if (escalation) task.escalation = structuredClone(escalation);
          else delete task.escalation;
        },
      }),
    ],
    ownerDelivery({
      chat,
      // As the gateway wires it: Relay hears of a Factory build's question through its case.
      conversation: async () => service.relayReach(SPEC_ID),
      attention: note,
      relayCase: (specId) => service.relayReach(specId),
    }),
    { now: () => new Date(now), every: () => () => {} },
  );
  const chain = () =>
    factoryChainItems({
      workflows: () => [{ recordId: WORKFLOW, items: build.items, saved: build.saved }],
      specOf: () => SPEC_ID,
      factory: () => tasks,
      holderOf: (itemId) => router.holderOf(itemId),
    });
  const incidents = () => {
    // As the gateway reads them: the router looks first.
    router.sweep();
    const items = chain();
    const listed = { projectId: PROJECT_ID, specId: SPEC_ID, title: "Inbox alerts" };
    return collectFactoryIncidents(
      tasks.some((task) => task.attention) ? [listed] : [],
      // The Factory lists the spec as waiting for as long as its build's question is open.
      build.items.length ? [{ projectId: PROJECT_ID, specId: SPEC_ID, title: "Inbox alerts" }] : [],
      new Date(now).toISOString(),
      (specId) => factoryChainStep(items, specId, "question"),
      (specId) => factoryChainStep(items, specId, "attention"),
    );
  };
  const failures: unknown[] = [];
  const leave = joinFactoryChain({
    router,
    supervisor: service,
    chain,
    incidents,
    failed: (cause) => failures.push(cause),
  });
  await service.start();
  if (reports) await service.handle({ action: "escalation", enabled: true });
  router.start();
  stops.push(async () => {
    leave();
    router.stop();
    await service.stop();
  });
  const open = () => service.snapshot().open;
  return {
    service,
    router,
    relay,
    briefs,
    chat,
    note,
    build,
    tasks,
    failures,
    open,
    holder: () => router.holderOf(stop ? STOP : ITEM),
    /** Moves the clock, then does what a minute brings: the router's sweep and an incident read. */
    async advance(minutes: number) {
      now += minutes * MINUTE;
      router.sweep();
      const report = incidents();
      await service.observeEvents(INCIDENT_ORIGINS.factory, report.events, report.settled);
    },
    until: <T>(what: string, check: () => T | undefined | false) =>
      waitForCondition(what, check, UNIT_CONDITION_WAIT_MS),
  };
}

it("leaves an unresolved build question with the person by default", async () => {
  const h = await harness("unreachable", { reports: false });
  await h.until("the case to reach the person", () => h.open()[0]?.owner === "person");
  expect(h.holder()).toMatchObject({ holder: null });
  expect(h.open()[0]?.question?.reason).toBe("relay_off");
  expect(h.briefs).toEqual([]);
});

it("briefs Relay about a waiting build only after its Work Owner's step ended, then asks the person", async () => {
  const h = await harness();
  await h.until("the Work Owner to get the question", () => h.holder()?.delivered);
  expect(h.holder()).toMatchObject({ holder: SPEC, delivered: true });

  // The Work Owner's step: the question is its alone. No case, so Relay cannot be briefed.
  for (let minute = 0; minute < ESCALATION_LIMITS.workOwnerMinutes - 1; minute += 3) {
    await h.advance(3);
    expect(h.holder()?.holder).toBe(SPEC);
    expect(h.open()).toEqual([]);
    expect(h.briefs).toEqual([]);
  }

  // The Work Owner did not answer in its window: the question moves to Relay, the case opens
  // and the Supervisor briefs Relay, which is the question's delivery to Relay.
  await h.advance(1);
  await h.until("Relay to be briefed", () => h.holder()?.delivered && h.briefs.length === 1);
  expect(h.holder()).toMatchObject({ holder: "relay", delivered: true });
  expect(h.briefs[0]).toContain("factory_waiting");
  expect(h.briefs[0]).toContain(SPEC_ID);
  expect(h.open()).toMatchObject([
    { subject: { kind: "spec", id: SPEC_ID }, owner: "relay", next: { action: "await_relay" } },
  ]);
  // The Work Owner was told once, and never again once Relay had it.
  expect(h.chat).toHaveBeenCalledTimes(1);

  // Relay's window ends too: the person, as the last step, under the owner chain's reason.
  await h.advance(ESCALATION_LIMITS.relayMinutes);
  await h.until("the case to reach the person", () => h.open()[0]?.owner === "person");
  expect(h.holder()).toMatchObject({ holder: null, movesAt: null });
  expect(h.open()[0]?.question).toMatchObject({
    reason: "owner_chain",
    text: "The spec's Work Owner and Relay did not settle this. Open the spec's build workflow and answer its question, or move the spec Back to Ready.",
  });
  expect(h.briefs).toHaveLength(1);
  expect(h.chat).toHaveBeenCalledTimes(1);

  // Answered: the chain ends and the case with it.
  h.build.items = [];
  await h.advance(1);
  await h.until("the case to end", () => h.open().length === 0);
  expect(h.holder()).toBeUndefined();
  expect(h.failures).toEqual([]);
});

it("briefs Relay at once when the Work Owner cannot be reached", async () => {
  const h = await harness("unreachable");
  await h.until("Relay to be briefed", () => h.holder()?.delivered && h.briefs.length === 1);
  expect(h.holder()).toMatchObject({ holder: "relay", delivered: true });
  expect(h.build.saved[0]?.history.map((entry) => [entry.holder, entry.why])).toEqual([
    [SPEC, "start"],
    ["relay", "unreachable"],
  ]);
  expect(h.open()).toMatchObject([{ owner: "relay", relay: { briefs: 1 } }]);
  expect(h.chat).toHaveBeenCalledTimes(1);
  expect(ladderViolations({ cases: h.open() } as never)).toEqual([]);
});

it("keeps the question at Relay's step, unbriefed, while Relay is only busy", async () => {
  const h = await harness("unreachable");
  h.relay.ready = false;
  h.relay.busy = true;
  // Never ready in this test, so nothing was briefed before the flags were set.
  await h.until("the case to open", () => h.open()[0]?.next?.action === "brief_relay");
  await h.advance(5);
  expect(h.holder()).toMatchObject({ holder: "relay", delivered: false });
  expect(h.briefs).toEqual([]);
  // Relay is free: the brief goes out and counts as the delivery.
  h.relay.ready = true;
  h.relay.busy = false;
  await h.advance(1);
  await h.until("Relay to be briefed", () => h.holder()?.delivered && h.briefs.length === 1);
});

it.each([
  ["a person's Stop holds Relay", "owner_chain"],
  ["Relay escalation is off", "relay_off"],
  ["Relay has no system-started turns left today", "owner_chain"],
] as const)("moves the question to the person at once when %s", async (limit, reason) => {
  const h = await harness();
  await h.until("the Work Owner to get the question", () => h.holder()?.delivered);
  if (limit === "a person's Stop holds Relay") h.relay.ready = false;
  if (limit === "Relay escalation is off")
    await h.service.handle({ action: "escalation", enabled: false });
  if (limit === "Relay has no system-started turns left today")
    for (let turn = 0; turn < DEBUG_LIMITS.relayDailyBriefs; turn++)
      await h.service.spendSystemTurn();
  expect(h.holder()?.holder).toBe(SPEC);
  expect(h.open()).toEqual([]);

  // The Work Owner's window ends: Relay's step is skipped in the same pass.
  await h.advance(ESCALATION_LIMITS.workOwnerMinutes);
  await h.until("the case to reach the person", () => h.open()[0]?.owner === "person");
  expect(h.holder()).toMatchObject({ holder: null });
  expect(h.build.saved[0]?.history.map((entry) => [entry.holder, entry.why])).toEqual([
    [SPEC, "start"],
    ["relay", "timeout"],
    [null, "unreachable"],
  ]);
  expect(h.open()[0]?.question?.reason).toBe(reason);
  expect(h.briefs).toEqual([]);
  expect(h.chat).toHaveBeenCalledTimes(1);
});

it("ends Relay's step when Relay asks the person or a limit returns the briefed case", async () => {
  for (const cause of ["asked", "switched off"] as const) {
    const h = await harness("unreachable");
    await h.until("Relay to be briefed", () => h.holder()?.delivered && h.briefs.length === 1);
    const id = h.open()[0]?.id ?? "";
    if (cause === "asked")
      expect(
        await h.service.tool("code60_incident_ask", { id, question: "Which branch is right?" }),
      ).toMatchObject({ outcome: "asked" });
    else await h.service.handle({ action: "escalation", enabled: false });
    await h.until("the question to reach the person", () => h.holder()?.holder === null);
    expect(h.open()[0]).toMatchObject({
      owner: "person",
      question: { reason: cause === "asked" ? "relay_asked" : "relay_off" },
    });
    expect(h.briefs).toHaveLength(1);
  }
});

it("keeps Relay's rung for a case a person handed to Relay after the chain ended", async () => {
  const h = await harness("unreachable");
  h.relay.ready = false;
  await h.until("the case to reach the person", () => h.open()[0]?.owner === "person");
  expect(h.open()[0]?.question?.reason).toBe("owner_chain");
  h.relay.ready = true;
  const id = h.open()[0]?.id ?? "";
  await h.service.handle({ action: "escalate", caseId: id });
  await h.until("Relay to be briefed", () => h.briefs.length === 1);
  // The person still holds the question on the chain; the case is Relay's for its window.
  expect(h.holder()).toMatchObject({ holder: null });
  expect(h.open()[0]).toMatchObject({ owner: "relay", next: { action: "await_relay" } });
});

it("opens no case for a Needs attention stop while its Work Owner holds it, then briefs Relay, then asks the person", async () => {
  const h = await harness("reachable", { stop: true });
  await h.until("the Work Owner to get the stop", () => h.holder()?.delivered);
  expect(h.holder()).toMatchObject({ holder: SPEC, delivered: true });
  expect(h.note).toHaveBeenCalledTimes(1);

  // The Work Owner's step: no case, so neither a brief nor a repair can act on the stop.
  for (let minute = 0; minute < ESCALATION_LIMITS.workOwnerMinutes - 1; minute += 3) {
    await h.advance(3);
    expect(h.holder()?.holder).toBe(SPEC);
    expect(h.open()).toEqual([]);
    expect(h.briefs).toEqual([]);
  }

  // Its window ends: the stop moves to Relay, the case opens and Relay is briefed.
  await h.advance(1);
  await h.until("Relay to be briefed", () => h.holder()?.delivered && h.briefs.length === 1);
  expect(h.holder()).toMatchObject({ holder: "relay", delivered: true });
  expect(h.briefs[0]).toContain("factory_attention");
  expect(h.open()).toMatchObject([
    { subject: { kind: "spec", id: SPEC_ID }, owner: "relay", next: { action: "await_relay" } },
  ]);
  expect(h.tasks[0]?.escalation).toMatchObject({ itemId: STOP, holder: "relay" });
  expect(ladderViolations({ cases: h.open() } as never)).toEqual([]);

  // Relay's window ends too: the person, under the owner chain's reason.
  await h.advance(ESCALATION_LIMITS.relayMinutes);
  await h.until("the case to reach the person", () => h.open()[0]?.owner === "person");
  expect(h.holder()).toMatchObject({ holder: null, movesAt: null });
  expect(h.open()[0]?.question?.reason).toBe("owner_chain");
  expect(h.briefs).toHaveLength(1);
  expect(h.note).toHaveBeenCalledTimes(1);

  // The spec left Needs attention: the chain ends and the case with it.
  delete h.tasks[0]?.attention;
  await h.advance(1);
  await h.until("the case to end", () => h.open().length === 0);
  expect(h.holder()).toBeUndefined();
  expect(h.failures).toEqual([]);
});

it("places a stop with the person at once when its Work Owner and Relay cannot be reached", async () => {
  const h = await harness("unreachable", { stop: true });
  h.relay.ready = false;
  await h.until("the case to reach the person", () => h.open()[0]?.owner === "person");
  expect(h.holder()).toMatchObject({ holder: null });
  expect(h.open()[0]).toMatchObject({
    symptoms: [{ code: "factory_attention" }],
    question: { reason: "owner_chain" },
  });
  expect(h.briefs).toEqual([]);
});

it("still opens the case of a stop that has no escalation", async () => {
  const h = await harness("reachable", { stop: true, routed: false });
  await h.advance(1);
  await h.until("Relay to be briefed", () => h.briefs.length === 1);
  expect(h.holder()).toBeUndefined();
  expect(h.note).not.toHaveBeenCalled();
  expect(h.open()).toMatchObject([{ owner: "relay", symptoms: [{ code: "factory_attention" }] }]);
});
