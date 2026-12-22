import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import type { PermissionAnswer, PermissionRequest } from "../../src/agents/index.js";
import {
  bindPermissions,
  createPermissionGate,
  type PermissionPolicyLink,
} from "../../src/core/kernel/index.js";
import { denyAll } from "../../src/core/kernel/permissions.js";
import { createOrchestrator } from "../../src/core/orchestrator.js";
import type { FakeSession } from "../fakes.js";
import { kernelHarness } from "../support/kernel-harness.js";

const SRC = join(import.meta.dirname, "..", "..", "src");
const request: PermissionRequest = { toolCallId: "t1", title: "Run", kind: "execute" };

async function session(): Promise<FakeSession> {
  const { agents } = kernelHarness();
  return (await agents.start({ name: "claude", command: ["agent"], cwd: "/repo" })) as FakeSession;
}

describe("kernel contract: permission answers (K3)", () => {
  it("answers only allow or deny, and denies when the decider fails or names anything else", async () => {
    const fake = await session();
    const answers: unknown[] = ["allow", "deny", { optionId: "always-1" }, "allow_always"];
    bindPermissions(fake, () => answers.shift() as PermissionAnswer);
    expect(await fake.requestPermission(request)).toBe("allow");
    expect(await fake.requestPermission(request)).toBe("deny");
    // Even a decider that ignores its type cannot name an always-allow option.
    expect(await fake.requestPermission(request)).toBe("deny");
    expect(await fake.requestPermission(request)).toBe("deny");

    bindPermissions(fake, () => {
      throw new Error("policy failed");
    });
    expect(await fake.requestPermission(request)).toBe("deny");
    bindPermissions(fake, async () => {
      throw new Error("policy failed later");
    });
    expect(await fake.requestPermission(request)).toBe("deny");
    bindPermissions(fake, denyAll);
    expect(await fake.requestPermission(request)).toBe("deny");
  });

  it("denies a request that was already withdrawn without consulting the decider", async () => {
    const fake = await session();
    let asked = 0;
    let handler: Parameters<FakeSession["onPermission"]>[0] | undefined;
    const bind = fake.onPermission.bind(fake);
    fake.onPermission = (next) => {
      handler = next;
      bind(next);
    };
    bindPermissions(fake, () => {
      asked += 1;
      return "allow";
    });
    expect(await handler?.(request, AbortSignal.abort())).toBe("deny");
    expect(asked).toBe(0);
  });

  it("is the only caller of session.onPermission outside agents and the commuter", () => {
    const callers = readdirSync(SRC, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => !/\.test\.tsx?$/.test(path))
      .filter((path) => /\.onPermission\s*\(/.test(readFileSync(path, "utf8")))
      .map((path) => relative(SRC, path).split(sep).join("/"))
      .filter((path) => !path.startsWith("agents/") && !path.startsWith("commuter/"));
    expect(callers).toEqual(["core/kernel/permissions.ts"]);
  });
});

function gateSetup(
  policies: readonly PermissionPolicyLink[],
  overrides: { headless?: boolean; accepting?: () => boolean; notify?: () => void } = {},
) {
  const { clock } = kernelHarness();
  const decisions: { toolCallId: string; answer: string; by: string }[] = [];
  const notified: string[] = [];
  let changes = 0;
  let next = 0;
  const gate = createPermissionGate({
    clock,
    policies,
    headless: overrides.headless ?? false,
    newId: () => `ask-${++next}`,
    accepting: overrides.accepting ?? (() => true),
    notify: (ask) => {
      overrides.notify?.();
      notified.push(ask.id);
    },
    decided: (decided, answer, by) =>
      decisions.push({ toolCallId: decided.toolCallId, answer, by }),
    changed: () => {
      changes += 1;
    },
  });
  return { clock, gate, decisions, notified, changes: () => changes };
}

const once = [
  { optionId: "always-1", name: "Always", kind: "allow_always" },
  { optionId: "once-1", name: "Once", kind: "allow_once" },
  { optionId: "reject-1", name: "Reject", kind: "reject_once" },
];

describe("kernel contract: permission gate (K3)", () => {
  it("lets the strictest policy win, denies on a throwing or unknown verdict and on an empty chain", async () => {
    const verdicts = async (...policies: PermissionPolicyLink[]) => {
      const { gate, decisions } = gateSetup(policies, { headless: true });
      const fake = await session();
      gate.bind(fake);
      const answer = await fake.requestPermission(request);
      expect(decisions).toEqual([{ toolCallId: "t1", answer, by: "policy" }]);
      return answer;
    };
    const allow = () => "allow" as const;
    const ask = () => "ask" as const;
    const deny = () => "deny" as const;
    expect(await verdicts(allow)).toBe("allow");
    expect(await verdicts(allow, allow)).toBe("allow");
    // A restricting policy can only make the base verdict stricter, never looser.
    expect(await verdicts(allow, deny)).toBe("deny");
    expect(await verdicts(deny, allow)).toBe("deny");
    expect(
      await verdicts(allow, () => {
        throw new Error("hook failed");
      }),
    ).toBe("deny");
    expect(await verdicts(allow, () => "always" as never)).toBe("deny");
    expect(await verdicts()).toBe("deny");
    // Headless turns ask into deny.
    expect(await verdicts(allow, ask)).toBe("deny");
  });

  it("holds an ask until the person answers, and records who decided", async () => {
    const { gate, decisions, notified, changes } = gateSetup([() => "allow", () => "ask"]);
    const fake = await session();
    gate.bind(fake);
    const first = fake.requestPermission({ ...request, options: once });
    const second = fake.requestPermission({ ...request, toolCallId: "t2" });
    await expect.poll(() => notified).toEqual(["ask-1", "ask-2"]);
    expect(gate.pending().map((ask) => [ask.id, ask.request.toolCallId])).toEqual([
      ["ask-1", "t1"],
      ["ask-2", "t2"],
    ]);
    expect(gate.pending()[0]?.askedAt).toBe("2026-11-02T12:00:00.000Z");

    expect(gate.answer("ask-2", "deny")).toBe(true);
    expect(await second).toBe("deny");
    // Whatever a caller passes, the answer is only allow or deny.
    expect(gate.answer("ask-1", { optionId: "always-1" } as never)).toBe(true);
    expect(await first).toBe("deny");
    expect(gate.answer("ask-1", "allow")).toBe(false);
    expect(gate.pending()).toEqual([]);
    expect(decisions).toEqual([
      { toolCallId: "t2", answer: "deny", by: "user" },
      { toolCallId: "t1", answer: "deny", by: "user" },
    ]);
    expect(changes()).toBe(2);
  });

  it("asks nobody when the agent offers no once-only allow option", async () => {
    const { gate, decisions, notified } = gateSetup([() => "ask"]);
    const fake = await session();
    gate.bind(fake);
    const alwaysOnly = [{ optionId: "always-1", name: "Always", kind: "allow_always" }];
    expect(await fake.requestPermission({ ...request, options: alwaysOnly })).toBe("deny");
    expect(notified).toEqual([]);
    expect(decisions).toEqual([{ toolCallId: "t1", answer: "deny", by: "policy" }]);
  });

  it("withdraws asks: all at once without a decision, or one when the agent aborts it", async () => {
    const { gate, decisions, notified, changes } = gateSetup([() => "ask"]);
    const fake = await session();
    gate.bind(fake);
    const first = fake.requestPermission(request);
    const second = fake.requestPermission({ ...request, toolCallId: "t2" });
    await expect.poll(() => notified).toHaveLength(2);
    gate.withdrawAll();
    expect(await first).toBe("deny");
    expect(await second).toBe("deny");
    expect(gate.pending()).toEqual([]);
    expect(decisions).toEqual([]);
    expect(changes()).toBe(0);

    const third = fake.requestPermission(request);
    await expect.poll(() => notified).toHaveLength(3);
    // FakeSession.cancel aborts every request the agent still has open.
    await fake.cancel();
    expect(await third).toBe("deny");
    expect(gate.pending()).toEqual([]);
    expect(changes()).toBe(1);
    expect(gate.answer("ask-3", "allow")).toBe(false);
  });

  it("denies without asking while nobody may be asked or when presenting the ask fails", async () => {
    let accepting = false;
    const closed = gateSetup([() => "ask"], { accepting: () => accepting });
    const fake = await session();
    closed.gate.bind(fake);
    expect(await fake.requestPermission(request)).toBe("deny");
    expect(closed.notified).toEqual([]);
    accepting = true;

    const broken = gateSetup([() => "ask"], {
      notify: () => {
        throw new Error("no window");
      },
    });
    broken.gate.bind(fake);
    expect(await fake.requestPermission(request)).toBe("deny");
    expect(broken.gate.pending()).toEqual([]);
  });

  it("asks only the person about the host's own actions, and denies them when headless", async () => {
    const interactive = gateSetup([() => "allow"]);
    const asked = interactive.gate.ask(request, new AbortController().signal);
    // The allow-all policy does not answer it.
    expect(interactive.notified).toEqual(["ask-1"]);
    interactive.gate.answer("ask-1", "allow");
    expect(await asked).toBe("allow");
    expect(interactive.decisions).toEqual([{ toolCallId: "t1", answer: "allow", by: "user" }]);

    const headless = gateSetup([() => "allow"], { headless: true });
    expect(await headless.gate.ask(request, new AbortController().signal)).toBe("deny");
    expect(headless.decisions).toEqual([{ toolCallId: "t1", answer: "deny", by: "policy" }]);
    expect(await interactive.gate.ask(request, AbortSignal.abort())).toBe("deny");
  });
});

describe("kernel contract: runs on the permission gate", () => {
  async function start(restrict?: readonly PermissionPolicyLink[]) {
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
        ...(restrict ? { restrict } : {}),
      },
    );
    orchestrator.start();
    await expect.poll(() => agents.sessions[0]?.turnActive).toBe(true);
    const id = orchestrator.runs()[0]?.id ?? "";
    return { orchestrator, store, id, fake: agents.sessions[0] as FakeSession };
  }

  it("saves pending asks in the run record and clears them once they are settled", async () => {
    const { orchestrator, store, id, fake } = await start();
    const answer = fake.requestPermission({ ...request, options: once });
    await expect.poll(() => orchestrator.runs()[0]?.pending).toHaveLength(1);
    const [pending] = orchestrator.runs()[0]?.pending ?? [];
    await expect
      .poll(async () => (await store.read(id)).pendingPermissions)
      .toEqual([
        {
          id: pending?.id,
          toolCallId: "t1",
          title: "Run",
          kind: "execute",
          askedAt: "2026-11-02T12:00:00.000Z",
        },
      ]);
    expect((await store.read(id)).status).toBe("waiting");

    expect(orchestrator.answerPermission(pending?.id ?? "", "allow")).toBe(true);
    expect(await answer).toBe("allow");
    await expect.poll(async () => (await store.read(id)).status).toBe("running");
    expect((await store.read(id)).pendingPermissions).toBeUndefined();
    await orchestrator.shutdown();
    const events = await store.readEvents(id);
    expect(events.filter((event) => event.type === "permission")).toEqual([
      expect.objectContaining({ toolCallId: "t1", decision: "allowed", by: "user" }),
    ]);
  });

  it("applies restricting policies after the base policy", async () => {
    const { orchestrator, store, id, fake } = await start([
      (asked) => (asked.title === "Read secrets" ? "deny" : "allow"),
    ]);
    // The base policy allows reads; the restricting policy denies this one.
    expect(
      await fake.requestPermission({ toolCallId: "r1", title: "Read secrets", kind: "read" }),
    ).toBe("deny");
    expect(
      await fake.requestPermission({ toolCallId: "r2", title: "Read notes", kind: "read" }),
    ).toBe("allow");
    // It cannot loosen the base policy's ask.
    const asked = fake.requestPermission(request);
    await expect.poll(() => orchestrator.runs()[0]?.pending).toHaveLength(1);
    await orchestrator.shutdown();
    expect(await asked).toBe("deny");
    const decisions = (await store.readEvents(id)).filter((event) => event.type === "permission");
    expect(decisions).toEqual([
      expect.objectContaining({ toolCallId: "r1", decision: "denied", by: "policy" }),
      expect.objectContaining({ toolCallId: "r2", decision: "allowed", by: "policy" }),
    ]);
  });
});
