import { describe, expect, it } from "vitest";
import type { PermissionAnswer, PermissionRequest } from "../../src/agents/index.js";
import {
  createPermissionGate,
  type PendingAsk,
  type PermissionCheck,
} from "../../src/core/kernel/index.js";

const request = (toolCallId: string, kind: PermissionRequest["kind"] = "edit") => ({
  toolCallId,
  title: `Tool ${toolCallId}`,
  kind,
});

function gate(
  policies: readonly PermissionCheck[],
  overrides: { canAsk?: boolean; accepting?: () => boolean } = {},
) {
  const recorded: string[] = [];
  const changes: { ids: string[]; change: string }[] = [];
  const permissions = createPermissionGate({
    idPrefix: "run-1",
    policies,
    canAsk: overrides.canAsk ?? true,
    accepting: overrides.accepting ?? (() => true),
    record: (asked, answer, by) => recorded.push(`${asked.toolCallId}:${answer}:${by}`),
    notify: (pending: readonly PendingAsk[], change) =>
      changes.push({ ids: pending.map((ask) => ask.request.toolCallId), change }),
  });
  return { permissions, recorded, changes };
}

const open = () => new AbortController().signal;

describe("kernel contract: permission gate (K3)", () => {
  it("lets the strictest verdict win and denies an empty chain or a failing check", async () => {
    const allow: PermissionCheck = () => "allow";
    const ask: PermissionCheck = () => "ask";
    const deny: PermissionCheck = () => "deny";
    const crash: PermissionCheck = () => {
      throw new Error("policy crashed");
    };
    const answers: PermissionAnswer[] = [];
    for (const chain of [[allow], [allow, deny], [deny, allow], [], [allow, crash]]) {
      const { permissions } = gate(chain);
      answers.push(await permissions.handle(request("t"), open()));
    }
    expect(answers).toEqual(["allow", "deny", "deny", "deny", "deny"]);

    const { permissions, changes } = gate([allow, ask]);
    void permissions.handle(request("t"), open());
    expect(changes).toEqual([{ ids: ["t"], change: "added" }]);
  });

  it("records policy decisions, and denies an ask where nobody can answer (SEC-2.1.3)", async () => {
    const { permissions, recorded, changes } = gate([() => "ask"], { canAsk: false });
    await expect(permissions.handle(request("t1"), open())).resolves.toBe("deny");
    expect(recorded).toEqual(["t1:deny:policy"]);
    expect(changes).toEqual([]);
  });

  it("denies a new ask unseen while the caller is stopping or the request is already aborted", async () => {
    let accepting = false;
    const { permissions, recorded, changes } = gate([() => "ask"], { accepting: () => accepting });
    await expect(permissions.handle(request("t1"), open())).resolves.toBe("deny");
    accepting = true;
    await expect(permissions.handle(request("t2"), AbortSignal.abort())).resolves.toBe("deny");
    expect({ recorded, changes, pending: permissions.pending() }).toEqual({
      recorded: [],
      changes: [],
      pending: [],
    });
  });

  it("holds asks with unique IDs until a person answers, and never re-evaluates them (SEC-2.1.6)", async () => {
    let verdict: "ask" | "allow" = "ask";
    const { permissions, recorded, changes } = gate([() => verdict]);
    const first = permissions.handle(request("t1"), open());
    const second = permissions.handle(request("t2"), open());
    const ids = permissions.pending().map((ask) => ask.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^run-1#\d+$/);

    // A later, looser policy decides only new requests; the held ones still wait.
    verdict = "allow";
    await expect(permissions.handle(request("t3"), open())).resolves.toBe("allow");
    expect(permissions.pending().map((ask) => ask.request.toolCallId)).toEqual(["t1", "t2"]);

    expect(permissions.answer(ids[1] as string, "deny")).toBe(true);
    expect(permissions.answer(ids[1] as string, "allow")).toBe(false);
    expect(permissions.answer("run-1#missing", "allow")).toBe(false);
    expect(permissions.answer(ids[0] as string, "allow")).toBe(true);
    await expect(Promise.all([first, second])).resolves.toEqual(["allow", "deny"]);
    expect(recorded).toEqual(["t3:allow:policy", "t2:deny:user", "t1:allow:user"]);
    expect(changes).toEqual([
      { ids: ["t1"], change: "added" },
      { ids: ["t1", "t2"], change: "added" },
      { ids: ["t1"], change: "settled" },
      { ids: [], change: "settled" },
    ]);
  });

  it("denies without recording when the agent withdraws an ask or the caller withdraws all", async () => {
    const { permissions, recorded, changes } = gate([() => "ask"]);
    const withdrawn = new AbortController();
    const first = permissions.handle(request("t1"), withdrawn.signal);
    const second = permissions.handle(request("t2"), open());
    const third = permissions.handle(request("t3"), open());
    withdrawn.abort();
    await expect(first).resolves.toBe("deny");
    permissions.withdrawAll();
    permissions.withdrawAll();
    await expect(Promise.all([second, third])).resolves.toEqual(["deny", "deny"]);
    expect(recorded).toEqual([]);
    expect(permissions.pending()).toEqual([]);
    expect(changes.slice(3)).toEqual([
      { ids: ["t2", "t3"], change: "settled" },
      { ids: [], change: "withdrawn" },
    ]);
  });
});
