import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import {
  relayStatus,
  type SpecChatContext,
  specChat,
  specChatStatus,
  specPage,
  specPageLabel,
  startSpecChat,
} from "./spec-chat.js";

const SPEC = "00000000-0000-4000-8000-000000000002";
const relayChat = (run: Record<string, unknown> | null = { status: "idle" }) =>
  ({
    kind: "relay",
    conversationId: "relay-conv",
    run: run && { id: "relay-run", pending: [], stopping: false, modeChanging: false, ...run },
  }) as unknown as OrchestrationChat;

const ownChat = (extra: Record<string, unknown> = {}) =>
  ({
    kind: "project",
    projectId: "instance-1",
    spec: { id: SPEC },
    run: { id: "spec-run", pending: [], stopping: false, modeChanging: false },
    ...extra,
  }) as unknown as OrchestrationChat;
const knownProjects = [
  { id: "stored-1", path: "/repo", openedAt: "", instanceId: "instance-1", loaded: {} },
];

const context = (relay: OrchestrationChat | undefined, ...others: OrchestrationChat[]) => {
  const ask = { setOpen: vi.fn() };
  const api = {
    orchestrationChatAction: vi.fn(async (action: { projectId?: string }) => ({
      type: "chat-opened",
      projectId: action.projectId,
      id: "spec-run",
    })),
    openProject: vi.fn(async () => "instance-2"),
  };
  return {
    ask,
    api,
    context: {
      api,
      state: {
        snapshot: {
          chats: [...(relay ? [relay] : []), ...others],
          database: "/db",
          knownProjects,
          databaseEpoch: 7,
        },
        chatEventsByRun: {},
      },
      ask,
    } as unknown as SpecChatContext,
  };
};

describe("the Specs page's one assistant", () => {
  it("names the spec, or a new one, by its project folder", () => {
    expect(specPage("/repo", SPEC)).toEqual({ kind: "spec", project: "/repo", specId: SPEC });
    expect(specPage("/repo", undefined)).toEqual({ kind: "spec", project: "/repo" });
    expect(specPageLabel("JSON output")).toBe("Spec: JSON output");
    expect(specPageLabel(undefined)).toBe("New spec");
  });

  it("is Relay, which takes a request while it works and waits only while it changes", () => {
    expect(relayStatus(undefined)).toBe("none");
    expect(relayStatus(relayChat(null))).toBe("none");
    expect(relayStatus(relayChat({ status: "running" }))).toBe("ready");
    expect(relayStatus(relayChat({ stopping: true }))).toBe("busy");
    expect(relayStatus(relayChat({ modeChanging: true }))).toBe("busy");
  });

  it("is the spec's Work Owner for a saved spec: none until started, none once closed", () => {
    expect(specChatStatus(undefined)).toBe("none");
    expect(specChatStatus(ownChat({ archived: true }))).toBe("none");
    expect(specChatStatus(ownChat())).toBe("ready");
    const shown = context(relayChat(), ownChat({ run: { id: "r", stopping: true } }));
    expect(specChat(shown.context, true).status("/repo", SPEC)).toBe("busy");
    expect(specChat(context(relayChat()).context, true).status("/repo", SPEC)).toBe("none");
    expect(specChat(context(relayChat()).context, true).status("/repo", undefined)).toBe("ready");
  });

  it("sends an explicit file notification to the owning spec even when another chat is open", async () => {
    const sibling = "00000000-0000-4000-8000-000000000003";
    const shown = context(relayChat(), ownChat({ run: { id: "another-chat" } }));
    const chat = specChat(shown.context, true);
    await chat.notifyFile?.("/repo", sibling, "Payments / tax.md");
    expect(shown.api.orchestrationChatAction.mock.calls).toEqual([
      [{ type: "new", projectId: "instance-1", spec: { id: sibling } }],
      [{ type: "send", id: "spec-run", text: "Payments / tax.md" }],
    ]);
    await chat.notifyFile?.("/repo", SPEC, "Orders / order.md");
    expect(shown.api.orchestrationChatAction).toHaveBeenLastCalledWith({
      type: "send",
      id: "another-chat",
      text: "Orders / order.md",
    });
  });

  it("starts the spec's Work Owner in its project, without opening Relay", async () => {
    const shown = context(relayChat());
    await specChat(shown.context, true).start("/repo", SPEC);
    expect(shown.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "new",
      projectId: "instance-1",
      spec: { id: SPEC },
    });
    expect(shown.ask.setOpen).not.toHaveBeenCalled();
  });

  it("opens the drawer only for a new spec", async () => {
    const running = context(relayChat(), ownChat());
    await specChat(running.context, true).start("/repo", SPEC);
    await specChat(running.context, true).start("/repo", undefined);
    expect(running.api.orchestrationChatAction).not.toHaveBeenCalled();
    expect(running.ask.setOpen).toHaveBeenCalledTimes(1);
  });

  it("opens a spec's project that is not loaded, then starts its chat there", async () => {
    const closed = context(relayChat());
    await specChat(closed.context, true).start("/elsewhere", SPEC);
    expect(closed.api.openProject).toHaveBeenCalledWith("/elsewhere", 7);
    expect(closed.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "new",
      projectId: "instance-2",
      spec: { id: SPEC },
    });
    expect(closed.ask.setOpen).not.toHaveBeenCalled();
  });

  it("starts a spec's Work Owner in its loaded project without opening it again", async () => {
    const api = {
      openProject: vi.fn(async () => "unused"),
      orchestrationChatAction: vi.fn(async (action: { projectId?: string }) => ({
        type: "chat-opened",
        projectId: action.projectId,
        id: "spec-run",
      })),
    };
    await startSpecChat(api as never, { knownProjects } as never, "/repo", SPEC);
    expect(api.openProject).not.toHaveBeenCalled();
    expect(api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "new",
      projectId: "instance-1",
      spec: { id: SPEC },
    });
    // A project that cannot be opened says so, and no chat starts.
    api.openProject.mockRejectedValueOnce(
      new Error("This project is not in the database's history"),
    );
    await expect(startSpecChat(api as never, {}, "/gone", SPEC)).rejects.toThrow("history");
    expect(api.orchestrationChatAction).toHaveBeenCalledTimes(1);
  });

  it("sends a step request to the spec's Work Owner, and shows the reply", async () => {
    const shown = context(relayChat(), ownChat());
    await specChat(shown.context, true).send("/repo", SPEC, "Write the design.");
    expect(shown.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "send",
      id: "spec-run",
      text: "Write the design.",
    });
    expect(shown.ask.setOpen).not.toHaveBeenCalled();
  });

  it("sends a new spec's request to Relay with the page", async () => {
    const shown = context(relayChat());
    await specChat(shown.context, true).send("/repo", undefined, "Write a spec.");
    expect(shown.ask.setOpen).toHaveBeenCalledWith(true);
    expect(shown.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "send",
      id: "relay-run",
      text: "Write a spec.",
      page: { kind: "spec", project: "/repo" },
    });
  });

  it("refuses to send while the chat is not ready", async () => {
    await expect(
      specChat(context(relayChat()).context, true).send("/repo", SPEC, "x"),
    ).rejects.toThrow("The spec's Work Owner is not ready.");
    await expect(
      specChat(context(undefined).context, true).send("/repo", undefined, "x"),
    ).rejects.toThrow("Relay is not ready.");
  });

  it("shows a writable composer before the first message without starting a session", () => {
    const shown = context(relayChat());
    const chat = specChat(shown.context, true);
    const html = renderToStaticMarkup(chat.bar("/repo", SPEC, { title: "T" }));
    expect(html).not.toContain("Start Work Owner");
    const box = html.slice(html.indexOf("<textarea"), html.indexOf("</textarea>"));
    expect(box).toContain('aria-label="Message"');
    expect(box).not.toContain("disabled");
    expect(shown.api.orchestrationChatAction).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(chat.bar("/repo", undefined, { title: undefined }))).toBe("");
  });

  it("targets only the run confirmed by the spec's own project", async () => {
    const { api, context: ctx } = context(undefined);
    await expect(startSpecChat(ctx.api, { knownProjects } as never, "/repo", SPEC)).resolves.toBe(
      "spec-run",
    );
    api.orchestrationChatAction.mockResolvedValueOnce({
      type: "chat-opened",
      projectId: "another",
      id: "other-run",
    });
    await expect(startSpecChat(ctx.api, { knownProjects } as never, "/repo", SPEC)).rejects.toThrow(
      "Could not open",
    );
  });

  it("embeds the saved spec's writable chat without Relay's page tag", () => {
    const chat = specChat(context(relayChat(), ownChat()).context, true);
    const html = renderToStaticMarkup(chat.bar("/repo", SPEC, { title: "T" }));
    expect(html).toContain('data-chat-id="spec-run"');
    expect(html).not.toContain('data-chat-id="relay-run"');
    expect(html).not.toContain('aria-label="Remove Spec: T"');
    const box = html.slice(html.indexOf("<textarea"), html.indexOf("</textarea>"));
    expect(box).toContain('aria-label="Message"');
    expect(box).not.toContain("disabled");
  });
});
