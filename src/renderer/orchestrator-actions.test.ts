import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";
import { bindDatabaseWrites } from "./database-api.js";
import { UnknownOutcomeError } from "./error-message.js";
import { useOrchestratorActions } from "./orchestrator-actions.js";

const hooks = vi.hoisted(() => ({
  memo: undefined as unknown,
  memoDeps: undefined as readonly unknown[] | undefined,
  effectDeps: undefined as readonly unknown[] | undefined,
  cleanup: undefined as (() => void) | undefined,
}));
const changed = (before: readonly unknown[] | undefined, after: readonly unknown[]) =>
  !before ||
  before.length !== after.length ||
  after.some((value, i) => !Object.is(value, before[i]));

// Supporting hook-lifetime checks. Desktop CI exercises the real React/IPC send path.
vi.mock("react", () => ({
  useMemo: (compute: () => unknown, dependencies: readonly unknown[]) => {
    if (changed(hooks.memoDeps, dependencies)) hooks.memo = compute();
    hooks.memoDeps = dependencies;
    return hooks.memo;
  },
  useEffect: (effect: () => () => void, dependencies: readonly unknown[]) => {
    if (changed(hooks.effectDeps, dependencies)) {
      hooks.cleanup?.();
      hooks.cleanup = effect();
    }
    hooks.effectDeps = dependencies;
  },
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
beforeEach(() => {
  hooks.memoDeps = undefined;
  hooks.effectDeps = undefined;
});
afterEach(() => {
  hooks.cleanup?.();
  hooks.cleanup = undefined;
});

it.each([true, false])(
  "keeps a pending send across database wrapper changes only for application owners (%s)",
  async (applicationOwned) => {
    let finish!: () => void;
    const orchestrationChatAction = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    const api = { orchestrationChatAction } as unknown as ApplicationClient;
    const first = useOrchestratorActions(
      bindDatabaseWrites(api, 1),
      "/a",
      "chat",
      applicationOwned,
    );
    const sent = first.action({ type: "send", id: "run", text: "request" });
    const second = useOrchestratorActions(
      bindDatabaseWrites(api, 2),
      "/b",
      "chat",
      applicationOwned,
    );
    expect(second.action === first.action).toBe(applicationOwned);
    expect(second.pending).toBe(applicationOwned ? "send" : null);
    finish();
    expect(await sent).toBe(applicationOwned);
    expect(orchestrationChatAction).toHaveBeenCalledExactlyOnceWith({
      type: "send",
      id: "run",
      text: "request",
    });
  },
);

it("still rejects late results after conversation or transport replacement", async () => {
  let finish!: () => void;
  const api = {
    orchestrationChatAction: () =>
      new Promise<undefined>((resolve) => {
        finish = () => resolve(undefined);
      }),
  } as unknown as ApplicationClient;
  const first = useOrchestratorActions(api, null, "a", true);
  const sent = first.action({ type: "send", id: "run-a", text: "request" });
  const second = useOrchestratorActions(api, null, "b", true);
  expect(second.action).not.toBe(first.action);
  finish();
  expect(await sent).toBe(false);
  const pending = second.action({ type: "send", id: "run-b", text: "request" });
  const third = useOrchestratorActions(
    { ...api, orchestrationChatAction: vi.fn(async () => undefined) },
    null,
    "b",
    true,
  );
  expect(third.action).not.toBe(second.action);
  finish();
  expect(await pending).toBe(false);
});

it("hands an edited queued message back to the caller, but not to a replaced conversation", async () => {
  const item = {
    id: "00000000-0000-4000-8000-000000000001",
    text: "Queued",
    queuedAt: 1,
    state: "waiting" as const,
  };
  const orchestrationChatAction = vi.fn(async () => ({ type: "queue-edited" as const, item }));
  const api = { orchestrationChatAction } as unknown as ApplicationClient;
  const receive = vi.fn();
  const actions = useOrchestratorActions(api, null, "queue", true);
  const request = { type: "edit-queued" as const, id: "run", itemId: item.id };
  expect(await actions.action(request, receive)).toBe(true);
  expect(orchestrationChatAction).toHaveBeenCalledWith(request);
  expect(receive).toHaveBeenCalledExactlyOnceWith({ type: "queue-edited", item });

  let finish!: () => void;
  orchestrationChatAction.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ type: "queue-edited", item });
      }),
  );
  const late = vi.fn();
  const pending = actions.action(request, late);
  useOrchestratorActions(api, null, "other", true);
  finish();
  expect(await pending).toBe(false);
  expect(late).not.toHaveBeenCalled();
});

it("tells an unconfirmed outcome from a refusal", async () => {
  const orchestrationChatAction = vi
    .fn()
    .mockRejectedValueOnce(new UnknownOutcomeError())
    .mockRejectedValueOnce(new Error("Could not send images."))
    .mockResolvedValueOnce(undefined);
  const api = { orchestrationChatAction } as unknown as ApplicationClient;
  const actions = useOrchestratorActions(api, null, "outcomes", true);
  const request = { type: "send" as const, id: "run", text: "hello" };
  expect(await actions.outcome(request)).toBe("unknown");
  expect(useOrchestratorActions(api, null, "outcomes", true).error).toContain(
    "Connection lost before Code60 confirmed",
  );
  expect(await actions.outcome(request)).toBe("refused");
  expect(await actions.outcome(request)).toBe("accepted");
});
