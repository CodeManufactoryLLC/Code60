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
  it("edits, pauses or resumes, archives or deletes an assistant, and offers nothing for an archived one (REQ-015)", () => {
    expect(assistantActions(item({ assistant: ref }))).toEqual([
      "Edit",
      "Pause",
      "Archive",
      "Delete",
    ]);
    expect(assistantActions(item({ assistant: { ...ref, paused: { schedules: [] } } }))).toEqual([
      "Edit",
      "Resume",
      "Archive",
      "Delete",
    ]);
    expect(assistantActions(item({ assistant: { ...ref, archived: true } }))).toEqual([]);
  });

  it("offers nothing on other rows", () => {
    expect(assistantActions(item({}))).toEqual([]);
    expect(assistantActions(item({ kind: "worker", assistant: ref }))).toEqual([]);
    expect(assistantActions(item({ kind: "relay" }))).toEqual([]);
  });

  it("sends the request each action names, at the assistant's revision", () => {
    expect(assistantRequest("Edit", ref)).toEqual({ type: "read", id: "a" });
    for (const [action, type] of [
      ["Pause", "pause"],
      ["Resume", "resume"],
      ["Archive", "archive"],
      ["Delete", "delete"],
    ] as const)
      expect(assistantRequest(action, ref)).toEqual({ type, id: "a", revision: 3 });
  });

  it("names what failed", () => {
    expect(assistantFailure("Edit")).toBe("Could not open the assistant.");
    expect(assistantFailure("Archive")).toBe("Could not archive the assistant.");
    expect(assistantFailure("Pause")).toBe("Could not pause the assistant.");
    expect(assistantFailure("Resume")).toBe("Could not resume the assistant.");
    expect(assistantFailure("Delete")).toBe("Could not delete the assistant.");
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
