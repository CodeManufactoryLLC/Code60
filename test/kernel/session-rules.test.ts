import { describe, expect, it } from "vitest";
import { type AgentSession, openSession, type PermissionRequest } from "../../src/agents/index.js";
import { CODE_MODE_EXECUTE_TOOL } from "../../src/contracts/index.js";
import { createPermissionGate, type PermissionPolicyLink } from "../../src/core/kernel/index.js";
import { createOrchestrator } from "../../src/core/orchestrator.js";
import type { FakeSession } from "../fakes.js";
import { createFakeAgent } from "../fixtures/fake-agent-app.mjs";
import { kernelHarness } from "../support/kernel-harness.js";

// "Allow for this session" (SEC-2.2.7): a rule Code60 holds in memory for one exact request in
// one agent session, which still answers the agent only with a once-only option (SEC-2.2.1).

const once = [
  { optionId: "always-1", name: "Always", kind: "allow_always" },
  { optionId: "once-1", name: "Once", kind: "allow_once" },
  { optionId: "reject-1", name: "Reject", kind: "reject_once" },
];
const command: PermissionRequest = {
  toolCallId: "t1",
  title: "npm test",
  kind: "execute",
  inputDigest: "digest-npm-test",
  options: once,
};

async function session(): Promise<FakeSession> {
  const { agents } = kernelHarness();
  return (await agents.start({ name: "claude", command: ["agent"], cwd: "/repo" })) as FakeSession;
}

function gateSetup(
  policies: readonly PermissionPolicyLink[],
  overrides: { sessionRules?: boolean; headless?: boolean } = {},
) {
  const { clock } = kernelHarness();
  const decisions: { toolCallId: string; answer: string; by: string; rule?: string }[] = [];
  const notified: string[] = [];
  let next = 0;
  const gate = createPermissionGate({
    clock,
    policies,
    headless: overrides.headless ?? false,
    ...(overrides.sessionRules === false ? {} : { sessionRules: true }),
    newId: () => `run#${++next}`,
    accepting: () => true,
    notify: (ask) => notified.push(ask.id),
    decided: (decided, answer, by, rule) =>
      decisions.push({
        toolCallId: decided.toolCallId,
        answer,
        by,
        ...(rule === undefined ? {} : { rule }),
      }),
    changed: () => {},
  });
  return { gate, decisions, notified };
}

/** Asks once, answers "Allow for this session", and returns the rule's ID. */
async function allowForSession(
  setup: ReturnType<typeof gateSetup>,
  fake: FakeSession,
  request: PermissionRequest = command,
): Promise<string> {
  const first = fake.requestPermission(request);
  await expect.poll(() => setup.gate.pending()).toHaveLength(1);
  const [ask] = setup.gate.pending();
  expect(ask?.sessionRule).toBe(true);
  expect(setup.gate.answer(ask?.id ?? "", "allow-session")).toBe(true);
  expect(await first).toBe("allow");
  const [rule] = setup.gate.sessionRules();
  return rule?.id ?? "";
}

describe("session rules on the permission gate (SEC-2.2.7)", () => {
  it("allows an identical request in the same session without asking, as a once-only allow", async () => {
    const setup = gateSetup([() => "ask"]);
    const fake = await session();
    setup.gate.bind(fake);
    await allowForSession(setup, fake);
    expect(setup.gate.sessionRules()).toEqual([
      { id: "run#2", title: "npm test", kind: "execute" },
    ]);

    // The same request again, under a new tool call, is allowed by the rule.
    expect(await fake.requestPermission({ ...command, toolCallId: "t2" })).toBe("allow");
    expect(await fake.requestPermission({ ...command, toolCallId: "t3" })).toBe("allow");
    expect(setup.notified).toEqual(["run#1"]);
    expect(setup.gate.pending()).toEqual([]);
    expect(setup.decisions).toEqual([
      { toolCallId: "t1", answer: "allow", by: "user", rule: "session" },
      { toolCallId: "t2", answer: "allow", by: "policy", rule: "session" },
      { toolCallId: "t3", answer: "allow", by: "policy", rule: "session" },
    ]);
  });

  it("still asks for a request that differs in its input, title, kind or MCP tool", async () => {
    const setup = gateSetup([() => "ask"]);
    const fake = await session();
    setup.gate.bind(fake);
    await allowForSession(setup, fake);
    const different: PermissionRequest[] = [
      { ...command, toolCallId: "d1", inputDigest: "digest-rm-rf" },
      { ...command, toolCallId: "d2", title: "npm test -- --watch" },
      { ...command, toolCallId: "d3", kind: "edit" },
      { ...command, toolCallId: "d4", mcp: { server: "docs", tool: "query" } },
    ];
    const answers = different.map((request) => fake.requestPermission(request));
    await expect.poll(() => setup.gate.pending()).toHaveLength(4);
    for (const ask of setup.gate.pending()) setup.gate.answer(ask.id, "deny");
    expect(await Promise.all(answers)).toEqual(["deny", "deny", "deny", "deny"]);
  });

  it("still asks in a different agent session, and in another run's gate", async () => {
    const setup = gateSetup([() => "ask"]);
    const fake = await session();
    setup.gate.bind(fake);
    await allowForSession(setup, fake);

    // A new agent session of the same run starts without the rule.
    const replacement = await session();
    setup.gate.bind(replacement);
    expect(setup.gate.sessionRules()).toEqual([]);
    const again = replacement.requestPermission({ ...command, toolCallId: "t2" });
    await expect.poll(() => setup.gate.pending()).toHaveLength(1);
    setup.gate.withdrawAll();
    expect(await again).toBe("deny");

    // Another run, or the same run after a backend restart, has a gate of its own.
    const other = gateSetup([() => "ask"]);
    const otherFake = await session();
    other.gate.bind(otherFake);
    const elsewhere = otherFake.requestPermission(command);
    await expect.poll(() => other.notified).toHaveLength(1);
    other.gate.withdrawAll();
    expect(await elsewhere).toBe("deny");
  });

  it("ends a rule when the person stops allowing it or the session's rules are cleared", async () => {
    const setup = gateSetup([() => "ask"]);
    const fake = await session();
    setup.gate.bind(fake);
    const ruleId = await allowForSession(setup, fake);

    // "revoke" names only a rule, never an ask.
    expect(setup.gate.answer("run#99", "revoke")).toBe(false);
    expect(setup.gate.answer(ruleId, "revoke")).toBe(true);
    expect(setup.gate.answer(ruleId, "revoke")).toBe(false);
    expect(setup.gate.sessionRules()).toEqual([]);
    const asked = fake.requestPermission({ ...command, toolCallId: "t2" });
    await expect.poll(() => setup.gate.pending()).toHaveLength(1);
    const [ask] = setup.gate.pending();
    expect(setup.gate.answer(ask?.id ?? "", "revoke")).toBe(false);
    expect(setup.gate.answer(ask?.id ?? "", "allow-session")).toBe(true);
    expect(await asked).toBe("allow");

    // As when the run ends.
    setup.gate.clearSessionRules();
    expect(setup.gate.sessionRules()).toEqual([]);
    const later = fake.requestPermission({ ...command, toolCallId: "t3" });
    await expect.poll(() => setup.gate.pending()).toHaveLength(1);
    setup.gate.withdrawAll();
    expect(await later).toBe("deny");
  });

  it("allows an identical ask that was already waiting when the rule is made", async () => {
    const setup = gateSetup([() => "ask"]);
    const fake = await session();
    setup.gate.bind(fake);
    const first = fake.requestPermission(command);
    const second = fake.requestPermission({ ...command, toolCallId: "t2" });
    const unrelated = fake.requestPermission({ ...command, toolCallId: "t3", inputDigest: "x" });
    await expect.poll(() => setup.gate.pending()).toHaveLength(3);
    expect(setup.gate.answer("run#1", "allow-session")).toBe(true);
    expect(await first).toBe("allow");
    expect(await second).toBe("allow");
    expect(setup.gate.pending().map((ask) => ask.request.toolCallId)).toEqual(["t3"]);
    setup.gate.withdrawAll();
    expect(await unrelated).toBe("deny");
    expect(setup.decisions).toEqual([
      { toolCallId: "t1", answer: "allow", by: "user", rule: "session" },
      { toolCallId: "t2", answer: "allow", by: "policy", rule: "session" },
    ]);
  });

  it("lets a policy that denies decide before any rule", async () => {
    let verdict: "ask" | "deny" = "ask";
    const setup = gateSetup([() => verdict]);
    const fake = await session();
    setup.gate.bind(fake);
    await allowForSession(setup, fake);
    verdict = "deny";
    expect(await fake.requestPermission({ ...command, toolCallId: "t2" })).toBe("deny");
    expect(setup.decisions.at(-1)).toEqual({ toolCallId: "t2", answer: "deny", by: "policy" });
  });

  it("is never offered for a request without input, a Code Mode script, or Code60's own asks", async () => {
    const setup = gateSetup([() => "ask"]);
    const fake = await session();
    setup.gate.bind(fake);
    const { inputDigest: _digest, ...noInput } = command;
    const refused: PermissionRequest[] = [
      { ...noInput, toolCallId: "n1" },
      { ...command, toolCallId: "n2", script: "return 1" },
      {
        ...command,
        toolCallId: "n3",
        mcp: { server: "code60-script", tool: CODE_MODE_EXECUTE_TOOL },
      },
    ];
    const answers = refused.map((request) => fake.requestPermission(request));
    await expect.poll(() => setup.gate.pending()).toHaveLength(3);
    // A GitHub change and every other ask about Code60's own action (SEC-4.5.7).
    const own = setup.gate.ask({ ...command, toolCallId: "gh-1" }, new AbortController().signal);
    expect(setup.gate.pending()).toHaveLength(4);
    for (const ask of setup.gate.pending()) {
      expect(ask.sessionRule).toBe(false);
      // A forged "allow-session" answers nothing; the ask still waits for a real answer.
      expect(setup.gate.answer(ask.id, "allow-session")).toBe(false);
    }
    expect(setup.gate.pending()).toHaveLength(4);
    expect(setup.gate.sessionRules()).toEqual([]);
    for (const ask of setup.gate.pending()) setup.gate.answer(ask.id, "allow");
    expect(await Promise.all([...answers, own])).toEqual(["allow", "allow", "allow", "allow"]);
    expect(setup.gate.sessionRules()).toEqual([]);
  });

  it("is never offered by a gate that did not opt in, and never reaches a headless run", async () => {
    // Workflows, Factory builds and other gates without the option (KB-SUB-001).
    const off = gateSetup([() => "ask"], { sessionRules: false });
    const fake = await session();
    off.gate.bind(fake);
    const asked = fake.requestPermission(command);
    await expect.poll(() => off.gate.pending()).toHaveLength(1);
    const [ask] = off.gate.pending();
    expect(ask?.sessionRule).toBe(false);
    expect(off.gate.answer(ask?.id ?? "", "allow-session")).toBe(false);
    off.gate.answer(ask?.id ?? "", "allow");
    expect(await asked).toBe("allow");
    expect(off.gate.sessionRules()).toEqual([]);

    // Scheduled jobs and other headless runs deny without asking (SEC-2.1.2, SEC-2.1.3).
    const headless = gateSetup([() => "ask"], { headless: true });
    headless.gate.bind(fake);
    expect(await fake.requestPermission(command)).toBe("deny");
    expect(headless.notified).toEqual([]);
  });
});

describe("session rules over ACP (SEC-2.2.1, SEC-2.2.7)", () => {
  it("answers a request the rule allows with allow_once, never allow_always", async () => {
    const acp = await openSession(createFakeAgent(), { cwd: "/tmp", agentName: "fake" });
    const { clock } = kernelHarness();
    let next = 0;
    const asked: string[] = [];
    const gate = createPermissionGate({
      clock,
      policies: [() => "ask"],
      headless: false,
      sessionRules: true,
      newId: () => `run#${++next}`,
      accepting: () => true,
      notify: (ask) => {
        asked.push(ask.request.toolCallId);
        // The person allows the first request for the session and denies the different one.
        queueMicrotask(() =>
          gate.answer(ask.id, ask.request.toolCallId === "p1" ? "allow-session" : "deny"),
        );
      },
      decided: () => {},
      changed: () => {},
    });
    // The gate only answers permissions, which the bare ACP session already offers.
    gate.bind(acp as unknown as AgentSession);
    const messages: string[] = [];
    acp.onUpdate((update) => {
      if (update.type === "message") messages.push(update.text);
    });
    try {
      await acp.prompt(
        JSON.stringify([
          { permission: { id: "p1", title: "Run", kind: "execute", rawInput: { a: 1, b: [2] } } },
          // The same input with its keys in another order is the same request.
          { permission: { id: "p2", title: "Run", kind: "execute", rawInput: { b: [2], a: 1 } } },
          { permission: { id: "p3", title: "Run", kind: "execute", rawInput: { a: 2, b: [2] } } },
        ]),
      );
      expect(asked).toEqual(["p1", "p3"]);
      expect(messages).toEqual([
        "permission p1: opt-allow_once",
        "permission p2: opt-allow_once",
        "permission p3: opt-reject_once",
      ]);
      expect(gate.sessionRules()).toHaveLength(1);
    } finally {
      acp.close();
    }
  });
});

describe("session rules on a run", () => {
  it("offers the rule, records it on the run, keeps the digest in the backend, and ends it with the run", async () => {
    const { agents, git, clock, processes, store } = kernelHarness();
    agents.script = () => "hang";
    const orchestrator = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      {
        mode: "interactive",
        prompt: "Do it",
        agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/worktrees",
        turnTimeoutMs: 30_000,
        maxParallel: 1,
        policy: { default: "ask", read: "allow" },
      },
    );
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.turnActive).toBe(true);
    const id = orchestrator.runs()[0]?.id ?? "";
    const fake = agents.sessions[0] as FakeSession;

    const first = fake.requestPermission(command);
    await expect.poll(() => orchestrator.runs()[0]?.pending).toHaveLength(1);
    const [pending] = orchestrator.runs()[0]?.pending ?? [];
    expect(pending).toMatchObject({ toolCallId: "t1", allowForSession: true });
    expect(JSON.stringify(orchestrator.runs()[0])).not.toContain("digest-npm-test");
    await expect.poll(async () => (await store.read(id)).pendingPermissions).toHaveLength(1);
    expect(JSON.stringify(await store.read(id))).not.toContain("digest-npm-test");

    expect(orchestrator.answerPermission(pending?.id ?? "", "allow-session")).toBe(true);
    expect(await first).toBe("allow");
    expect(await fake.requestPermission({ ...command, toolCallId: "t2" })).toBe("allow");
    expect(orchestrator.runs()[0]?.sessionApprovals).toEqual([
      { id: expect.stringMatching(/#\d+$/), title: "npm test", kind: "execute" },
    ]);

    await orchestrator.shutdown();
    expect(orchestrator.runs()[0]?.sessionApprovals).toBeUndefined();
    const events = (await store.readEvents(id)).filter((event) => event.type === "permission");
    expect(events).toEqual([
      expect.objectContaining({
        toolCallId: "t1",
        decision: "allowed",
        by: "user",
        rule: "session",
      }),
      expect.objectContaining({
        toolCallId: "t2",
        decision: "allowed",
        by: "policy",
        rule: "session",
      }),
    ]);
    expect(JSON.stringify(await store.readEvents(id))).not.toContain("digest-npm-test");
  });

  it("never offers the rule on a headless run", async () => {
    const { agents, git, clock, processes, store } = kernelHarness();
    agents.script = () => "hang";
    const orchestrator = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      {
        mode: "headless",
        prompt: "Do it",
        agents: [{ name: "claude", config: { command: ["claude", "acp"] } }],
        base: "c0ffee",
        repoDir: "/repo",
        worktreeRoot: "/worktrees",
        turnTimeoutMs: 30_000,
        maxParallel: 1,
        policy: { default: "ask", read: "allow" },
      },
    );
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.turnActive).toBe(true);
    const fake = agents.sessions[0] as FakeSession;
    expect(await fake.requestPermission(command)).toBe("deny");
    expect(await fake.requestPermission({ ...command, toolCallId: "t2" })).toBe("deny");
    expect(orchestrator.runs()[0]?.pending).toEqual([]);
    expect(orchestrator.runs()[0]?.sessionApprovals).toBeUndefined();
    await orchestrator.shutdown();
  });
});
