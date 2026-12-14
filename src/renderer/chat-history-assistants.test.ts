import { describe, expect, it, vi } from "vitest";
import {
  assistantActions,
  assistantFailure,
  assistantRequest,
  focusNewAssistant,
  NEW_ASSISTANT_ID,
} from "./chat-history-assistants.js";
import type { ChatHistoryItem } from "./chat-history-model.js";

const item = (change: Partial<ChatHistoryItem>) =>
  ({ kind: "custom-agent", ...change }) as ChatHistoryItem;
const ref = { id: "a", revision: 3, archived: false };

describe("assistant actions", () => {
  it("edits or archives an assistant, and restores an archived one", () => {
    expect(assistantActions(item({ assistant: ref }))).toEqual(["Edit", "Archive"]);
    expect(assistantActions(item({ assistant: { ...ref, archived: true } }))).toEqual(["Restore"]);
  });

  it("offers nothing on other rows", () => {
    expect(assistantActions(item({}))).toEqual([]);
    expect(assistantActions(item({ kind: "worker", assistant: ref }))).toEqual([]);
    expect(assistantActions(item({ kind: "relay" }))).toEqual([]);
  });

  it("sends the request each action names, at the assistant's revision", () => {
    expect(assistantRequest("Edit", ref)).toEqual({ type: "read", id: "a" });
    expect(assistantRequest("Archive", ref)).toEqual({ type: "archive", id: "a", revision: 3 });
    expect(assistantRequest("Restore", ref)).toEqual({ type: "restore", id: "a", revision: 3 });
  });

  it("names what failed", () => {
    expect(assistantFailure("Edit")).toBe("Could not open the assistant.");
    expect(assistantFailure("Archive")).toBe("Could not archive the assistant.");
    expect(assistantFailure("Restore")).toBe("Could not restore the assistant.");
  });
});

describe("focusNewAssistant", () => {
  const frames = () => {
    const queued: (() => void)[] = [];
    return {
      queued,
      request: (callback: () => void) => queued.push(callback),
      cancel: vi.fn(),
      run: () => queued.shift()?.(),
    };
  };

  it("focuses New Assistant once the history shows it", () => {
    const button = { focus: vi.fn(), scrollIntoView: vi.fn() };
    let shown = false;
    const root = {
      getElementById: (id: string) =>
        shown && id === NEW_ASSISTANT_ID ? (button as unknown as HTMLElement) : null,
    };
    const clock = frames();
    focusNewAssistant(root, clock);
    clock.run();
    expect(button.focus).not.toHaveBeenCalled();
    shown = true;
    clock.run();
    expect(button.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(button.focus).toHaveBeenCalledOnce();
    expect(clock.queued).toHaveLength(0);
  });

  it("gives up after its frames, and stops when asked", () => {
    const clock = frames();
    focusNewAssistant({ getElementById: () => null }, clock, 2);
    clock.run();
    clock.run();
    expect(clock.queued).toHaveLength(0);
    const stopped = frames();
    const stop = focusNewAssistant({ getElementById: () => null }, stopped);
    stop();
    expect(stopped.cancel).toHaveBeenCalledWith(1);
  });
});
