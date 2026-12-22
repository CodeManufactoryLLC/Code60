import { describe, expect, it, vi } from "vitest";
import { ChatDraft, imageOf } from "./chat-draft.js";
import { OrchestratorActions } from "./orchestrator-actions.js";
import { WorkerActions } from "./worker-actions.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<undefined>((yes, no) => {
    resolve = () => yes(undefined);
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("separate chat action owners", () => {
  it.each([true, false])(
    "settles a shared image draft after Ask closes (accepted: %s)",
    async (accepted) => {
      const pending = deferred();
      const owner = new OrchestratorActions(
        { orchestrationChatAction: () => pending.promise },
        "relay",
        true,
      );
      const draft = new ChatDraft("relay");
      const image = {
        kind: "image",
        name: "screen.png",
        mimeType: "image/png",
        data: "cG5n",
      } as const;
      draft.edit("caption");
      draft.attach(image);
      const sent = draft.sent();
      const finish = draft.submitImages(sent);
      const receipt = owner.dispatch({
        type: "send",
        id: "relay",
        text: sent.text,
        images: [imageOf(image)],
      });
      owner.dispose();
      draft.edit("follow-up");
      if (accepted) pending.resolve();
      else pending.reject(new Error("Refused"));
      const outcome = await receipt;
      expect(outcome.current()).toBe(false);
      expect(outcome.accepted).toBe(accepted);
      finish(outcome.accepted);
      expect(owner.snapshot()).toEqual({ pending: null, error: "" });
      expect(draft.snapshot()).toMatchObject({
        text: "follow-up",
        attachments: [],
        storageError: "",
      });
      expect(draft.snapshot().unsent ?? []).toEqual(accepted ? [] : [sent]);
    },
  );
  it("serializes orchestrator actions, forwards captured identity and exposes failures", async () => {
    const pending = deferred();
    const api = { orchestrationChatAction: vi.fn(() => pending.promise) };
    const owner = new OrchestratorActions(api, "db/chat", true);
    const request = { type: "archive", id: "chat-a" } as const;
    const result = owner.action(request);
    expect(owner.snapshot().pending).toBe("archive");
    expect(await owner.action({ type: "archive", id: "chat-b" })).toBe(false);
    expect(api.orchestrationChatAction).toHaveBeenCalledExactlyOnceWith(request);
    pending.reject(new Error("Retry selection."));
    expect(await result).toBe(false);
    expect(owner.snapshot()).toEqual({ pending: null, error: "Retry selection." });
  });
  it("does not send disconnected or disposed conversations", async () => {
    const api = { orchestrationChatAction: vi.fn(async () => undefined) };
    const disconnected = new OrchestratorActions(api, "none", false);
    expect(await disconnected.action({ type: "archive", id: "chat" })).toBe(false);
    const disposed = new OrchestratorActions(api, "db/chat", true);
    disposed.dispose();
    expect(await disposed.action({ type: "archive", id: "chat" })).toBe(false);
    expect(api.orchestrationChatAction).not.toHaveBeenCalled();
  });
  it("restores a request only from a successful current Undo result, not a declined confirmation", async () => {
    const result = {
      type: "rewound" as const,
      checkpointId: "checkpoint",
      text: "Original request",
    };
    const api = {
      orchestrationChatAction: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(result),
    };
    const owner = new OrchestratorActions(api, "relay", true);
    const restore = vi.fn();
    const request = {
      type: "undo-request" as const,
      id: "chat",
      checkpointId: "checkpoint",
      replacesDraft: true,
    };
    await owner.action(request, restore);
    expect(restore).not.toHaveBeenCalled();
    await owner.action(request, restore);
    expect(restore).toHaveBeenCalledExactlyOnceWith(result);
    expect(owner.snapshot().pending).toBeNull();
  });
  it("invalidates old sends across disposal and effect replay without leaving pending stuck", async () => {
    const pending = deferred();
    const api = {
      orchestrationChatAction: vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(undefined),
    };
    const owner = new OrchestratorActions(api, "db/chat-a", true);
    const stale = owner.action({ type: "archive", id: "chat-a" });
    owner.dispose();
    owner.activate();
    expect(await owner.action({ type: "archive", id: "chat-b" })).toBe(true);
    pending.reject(new Error("Old failure"));
    expect(await stale).toBe(false);
    expect(owner.snapshot()).toEqual({ pending: null, error: "" });
  });
  it("keeps worker progress independent and never invents recovery actions", async () => {
    const pending = deferred();
    const api = { action: vi.fn(() => pending.promise) };
    const worker = new WorkerActions(api, "worker-a");
    const result = worker.act({ type: "stop", id: "worker-a" });
    expect(worker.snapshot().busy).toBe(true);
    expect(await worker.act({ type: "stop", id: "worker-b" })).toBe(false);
    pending.resolve();
    expect(await result).toBe(true);
    expect(api.action).toHaveBeenCalledExactlyOnceWith({ type: "stop", id: "worker-a" });
    expect(worker.snapshot()).toEqual({ busy: false, error: "" });
  });
  it("reports worker failure and discards late completion after A to B to A", async () => {
    const pending = deferred();
    const api = {
      action: vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockRejectedValue(new Error("Worker unavailable.")),
    };
    const old = new WorkerActions(api, "worker-a");
    const stale = old.act({ type: "stop", id: "worker-a" });
    old.dispose();
    const next = new WorkerActions(api, "worker-a");
    expect(await next.act({ type: "stop", id: "worker-a" })).toBe(false);
    expect(next.snapshot()).toEqual({ busy: false, error: "Worker unavailable." });
    pending.reject(new Error("Old failure"));
    expect(await stale).toBe(false);
    expect(old.snapshot()).toEqual({ busy: false, error: "" });
    expect(next.snapshot().error).toBe("Worker unavailable.");
  });
});
