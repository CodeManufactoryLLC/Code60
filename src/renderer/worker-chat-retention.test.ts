import { describe, expect, it } from "vitest";
import {
  KEPT_WORKER_CHATS,
  type KeptChat,
  keptChats,
  type RunState,
  showChat,
} from "./worker-chat-retention.js";

const chat = (id: string, owner = "project-a"): KeptChat => ({ key: `${owner}:${id}`, id, owner });

const keys = (list: KeptChat[]) => list.map((entry) => entry.key);

function rules(
  overrides: {
    states?: Record<string, RunState>;
    closed?: string[];
    protectedKeys?: string[];
    limit?: number;
  } = {},
) {
  return {
    runState: (entry: KeptChat) => overrides.states?.[entry.key] ?? "live",
    ownerOpen: (owner: string) => !overrides.closed?.includes(owner),
    protectedKeys: new Set(overrides.protectedKeys ?? []),
    ...(overrides.limit === undefined ? {} : { limit: overrides.limit }),
  };
}

function many(count: number, owner = "project-a"): KeptChat[] {
  return Array.from({ length: count }, (_, index) => chat(`w${index}`, owner));
}

describe("showChat", () => {
  it("appends a newly shown chat as the most recent", () => {
    const kept = [chat("a"), chat("b")];
    expect(keys(showChat(kept, chat("c")))).toEqual(["project-a:a", "project-a:b", "project-a:c"]);
    expect(keys(kept)).toEqual(["project-a:a", "project-a:b"]);
  });

  it("moves an already kept chat to the end", () => {
    const kept = [chat("a"), chat("b"), chat("c")];
    expect(keys(showChat(kept, chat("a")))).toEqual(["project-a:b", "project-a:c", "project-a:a"]);
  });

  it("returns the same array when the chat is already the most recent", () => {
    const kept = [chat("a"), chat("b")];
    expect(showChat(kept, chat("b"))).toBe(kept);
  });

  it("keeps Relay and project chats with the same id apart", () => {
    const kept = showChat([chat("a", "relay")], chat("a"));
    expect(keys(kept)).toEqual(["relay:a", "project-a:a"]);
  });
});

describe("keptChats", () => {
  it("keeps at most the cap, counting every owner together", () => {
    expect(KEPT_WORKER_CHATS).toBe(8);
    const kept = [...many(4, "project-a"), ...many(3, "project-b"), ...many(3, "relay")];
    const result = keptChats(kept, rules());
    expect(result).toHaveLength(KEPT_WORKER_CHATS);
    expect(keys(result)).toEqual(keys(kept.slice(2)));
  });

  it("releases the least recently shown chat first", () => {
    let kept = many(KEPT_WORKER_CHATS);
    kept = showChat(kept, chat("w0"));
    kept = showChat(kept, chat("new"));
    const result = keptChats(kept, rules());
    expect(keys(result)).not.toContain("project-a:w1");
    expect(keys(result)).toContain("project-a:w0");
    expect(keys(result).at(-1)).toBe("project-a:new");
  });

  it("honours a custom limit", () => {
    expect(keys(keptChats(many(3), rules({ limit: 1 })))).toEqual(["project-a:w2"]);
    expect(keptChats(many(3), rules({ limit: 0 }))).toEqual([]);
  });

  it("returns the same array when nothing is released", () => {
    const kept = many(KEPT_WORKER_CHATS);
    expect(keptChats(kept, rules())).toBe(kept);
    const empty: KeptChat[] = [];
    expect(keptChats(empty, rules())).toBe(empty);
  });

  it("releases chats whose run has ended", () => {
    const kept = [chat("a"), chat("b"), chat("c")];
    const result = keptChats(kept, rules({ states: { "project-a:b": "ended" } }));
    expect(keys(result)).toEqual(["project-a:a", "project-a:c"]);
  });

  it("forgets chats whose run left the run list", () => {
    const kept = [chat("a"), chat("b", "relay")];
    const result = keptChats(kept, rules({ states: { "relay:b": "missing" } }));
    expect(keys(result)).toEqual(["project-a:a"]);
  });

  it("never releases a chat because its run list has not loaded", () => {
    const kept = [chat("a"), chat("b", "relay")];
    const result = keptChats(
      kept,
      rules({ states: { "project-a:a": "unknown", "relay:b": "unknown" } }),
    );
    expect(result).toBe(kept);
  });

  it("releases every chat of a closed project and nothing else", () => {
    const kept = [chat("a"), chat("b", "project-b"), chat("c"), chat("d", "relay")];
    const result = keptChats(kept, rules({ closed: ["project-a"] }));
    expect(keys(result)).toEqual(["project-b:b", "relay:d"]);
  });

  it("counts the cap only after dropping released chats", () => {
    const kept = many(KEPT_WORKER_CHATS + 1);
    const result = keptChats(kept, rules({ states: { "project-a:w4": "ended" } }));
    expect(result).toHaveLength(KEPT_WORKER_CHATS);
    expect(keys(result)).toContain("project-a:w0");
  });

  describe("protected chats", () => {
    const target = chat("a");
    const kept = [target, chat("b"), chat("c", "relay")];

    it.each([
      ["ended", rules({ states: { "project-a:a": "ended" }, protectedKeys: [target.key] })],
      ["missing", rules({ states: { "project-a:a": "missing" }, protectedKeys: [target.key] })],
      ["closed owner", rules({ closed: ["project-a"], protectedKeys: [target.key] })],
      ["the cap", rules({ limit: 1, protectedKeys: [target.key] })],
    ])("survive the %s rule", (_rule, input) => {
      expect(keys(keptChats(kept, input))).toContain(target.key);
    });

    it("release the oldest unprotected chat instead of a protected one", () => {
      const list = many(KEPT_WORKER_CHATS + 1);
      // The three oldest stand in for the shown, selected and in-flight chats.
      const result = keptChats(list, rules({ protectedKeys: keys(list.slice(0, 3)) }));
      expect(result).toHaveLength(KEPT_WORKER_CHATS);
      expect(keys(result).slice(0, 3)).toEqual(["project-a:w0", "project-a:w1", "project-a:w2"]);
      expect(keys(result)).not.toContain("project-a:w3");
    });

    it("all stay when they alone exceed the cap", () => {
      const list = many(KEPT_WORKER_CHATS + 3);
      const others = [chat("x", "relay"), chat("y", "relay")];
      const result = keptChats([...others, ...list], rules({ protectedKeys: keys(list) }));
      expect(keys(result)).toEqual(keys(list));
    });

    it("keep every protected chat even when every rule applies at once", () => {
      const list = [chat("shown"), chat("selected"), chat("sending")];
      const result = keptChats(
        list,
        rules({
          states: { "project-a:shown": "ended", "project-a:selected": "missing" },
          closed: ["project-a"],
          protectedKeys: keys(list),
          limit: 0,
        }),
      );
      expect(result).toBe(list);
    });
  });
});
