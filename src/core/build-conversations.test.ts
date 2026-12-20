import { describe, expect, it, vi } from "vitest";
import type { WorkflowEvent } from "../contracts/index.js";
import { BuildConversations } from "./build-conversations.js";

function setup() {
  const events: WorkflowEvent[] = [];
  const owner = vi.fn(
    async (_message: string, _stop: AbortSignal): Promise<string | undefined> => undefined,
  );
  const open = vi.fn(async () => {
    throw new Error("Offline");
  });
  const record = vi.fn(async (kind: string, data: object) => {
    events.push({ sequence: events.length + 1, time: "", kind, detail: { ...data } });
    return true;
  });
  const start = () =>
    new BuildConversations("worker:original", {
      owner,
      open,
      record,
      history: async () => events,
      charge: () => {
        throw new Error("no session");
      },
    });
  const chat = start();
  const signal = new AbortController().signal;
  const send = async (to: string, message: string) => {
    const result = await chat.call({ to, message }, signal);
    if (!("id" in result)) throw new Error("Expected a sent message");
    return result.id;
  };
  return { start, chat, signal, send, owner, record, open };
}

describe("Build conversations", () => {
  it("leaves an unavailable colleague to the requester without creating a human question", async () => {
    const { chat, signal, send, owner, open, record } = setup();
    for (const to of ["owner", "specialist"]) {
      const id = await send(to, "Unclear requirement");
      expect(await chat.call({ read: id, wait: true }, signal)).toMatchObject({
        status: "unavailable",
        untrusted: true,
      });
    }
    expect(owner).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(record.mock.calls.map(([kind]) => kind)).toEqual([
      "collaboration_sent",
      "collaboration_reply",
      "collaboration_sent",
      "collaboration_reply",
    ]);
    await chat.close();
  });
  it("cancels a wait independently, abandons work on close, and never replays a pending message", async () => {
    const { start, chat, signal, send, owner } = setup();
    let finish!: (reply: string) => void;
    const remote = new Promise<string>((resolve) => {
      finish = resolve;
    });
    owner.mockImplementation(() => remote);
    const first = await send("owner", "One");
    const second = await send("owner", "Two");
    const reader = new AbortController();
    const listen = vi.spyOn(reader.signal, "addEventListener");
    const waiting = chat.call({ read: first, wait: true }, reader.signal);
    await vi.waitFor(() => expect(listen).toHaveBeenCalled());
    reader.abort(new Error("Read cancelled"));
    await expect(waiting).rejects.toThrow("Read cancelled");
    expect(owner).toHaveBeenCalledOnce();
    expect(owner.mock.calls[0]?.[1].aborted).toBe(false);
    await chat.close();
    expect(owner.mock.calls[0]?.[1].aborted).toBe(true);
    finish("late");
    const restored = start();
    for (const id of [first, second]) {
      expect(await restored.call({ read: id }, signal)).toMatchObject({ status: "interrupted" });
    }
    expect(owner).toHaveBeenCalledOnce();
    await restored.close();
  });
  it("does not contact a colleague without persisting the request", async () => {
    const { chat, send, owner, record } = setup();
    record.mockResolvedValueOnce(false);
    await expect(send("owner", "Why?")).rejects.toThrow("Could not save");
    expect(owner).not.toHaveBeenCalled();
    await chat.close();
  });
});
