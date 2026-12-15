import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, CustomAgent } from "../bridge/index.js";
import { AgentEditor, useAssistantManager } from "./custom-agents.js";

// Stand-in hooks run the manager without a DOM: state persists across calls to `use`.
const hookState = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hookState.index++;
    if (!(index in hookState.slots)) hookState.slots[index] = initial;
    return [
      hookState.slots[index],
      (value: unknown) => {
        hookState.slots[index] = value;
      },
    ];
  },
  useEffect: () => {},
  useRef: (current: unknown) => ({ current }),
}));

const agent: CustomAgent = {
  id: "a",
  revision: 2,
  archived: false,
  name: "Reviewer",
  instructions: "Review.",
};
const ref = { id: "a", revision: 2, archived: false };

function setup(customAgent?: ApplicationClient["customAgent"]) {
  hookState.slots = [];
  const onError = vi.fn();
  const api = { customAgent } as ApplicationClient;
  const use = () => {
    hookState.index = 0;
    return useAssistantManager(api, onError);
  };
  return { use, onError };
}

const editorOf = (node: unknown) =>
  isValidElement(node) && node.type === AgentEditor
    ? (node as ReactElement<{ agent: CustomAgent | "new" }>).props.agent
    : undefined;

describe("useAssistantManager", () => {
  it("manages nothing when the backend has no assistants", () => {
    expect(setup().use().manager).toBeUndefined();
  });

  it("opens the New Assistant editor, and waits while it is open", () => {
    const { use } = setup(vi.fn());
    use().manager?.create();
    const shown = use();
    expect(editorOf(shown.editor)).toBe("new");
    expect(shown.manager?.pending).toBe(true);
  });

  it("reads an assistant into the Edit editor", async () => {
    const customAgent = vi.fn(async () => ({ agent }));
    const { use } = setup(customAgent);
    use().manager?.run("Edit", ref);
    await vi.waitFor(() => expect(editorOf(use().editor)).toEqual(agent));
    expect(customAgent).toHaveBeenCalledWith({ type: "read", id: "a" });
  });

  it("archives and restores at the assistant's revision", async () => {
    const customAgent = vi.fn(async () => ({}));
    const { use } = setup(customAgent);
    use().manager?.run("Archive", ref);
    await vi.waitFor(() => expect(use().manager?.pending).toBe(false));
    use().manager?.run("Restore", { ...ref, archived: true });
    await vi.waitFor(() => expect(customAgent).toHaveBeenCalledTimes(2));
    expect(customAgent.mock.calls).toEqual([
      [{ type: "archive", id: "a", revision: 2 }],
      [{ type: "restore", id: "a", revision: 2 }],
    ]);
    expect(use().editor).toBeFalsy();
  });

  it("says what could not be done", async () => {
    const { use, onError } = setup(vi.fn(async () => Promise.reject(new Error())));
    use().manager?.run("Archive", ref);
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith("Could not archive the assistant."),
    );
  });
});
