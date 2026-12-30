import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CustomAgentSummary, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { agentLogoSource } from "./agent-logo.js";
import code60Logo from "./agent-logos/code60.svg";
import {
  agentTurnBylineIds,
  agentTurnSignatures,
  ChatAgentAvatar,
  resolveChatAgentIcon,
  resolveWorkerAgentIcon,
  sameChatAgentIcon,
} from "./chat-agent-icon.js";
import type { TimelineItem } from "./chat-timeline.js";
import { handleIconUrl } from "./handle-icon.js";

const fox = { animal: "fox", color: "blue", name: "Blue Fox" } as const;
const star = { shape: "ninja-star", color: "orange", name: "Orange Star" } as const;

describe("chat agent icon resolution", () => {
  it("uses the permanent Code60 60 icon for Relay and uninitialized chats", () => {
    expect(resolveChatAgentIcon(undefined)).toEqual({ url: code60Logo, mark: "relay" });
    const relay = {
      kind: "relay",
      conversationId: "relay",
      run: { agent: "claude" },
    } as unknown as OrchestrationChat;
    expect(resolveChatAgentIcon(relay)).toEqual({ url: code60Logo, mark: "relay" });
  });

  it("uses the Work Owner handle when available and falls back to the chat icon", () => {
    const owner = {
      kind: "project",
      campaign: { id: "camp-1" },
      conversationId: "owner-1",
    } as unknown as OrchestrationChat;
    const assigned = resolveChatAgentIcon({ ...owner, handle: fox });
    expect(assigned).toEqual({ mark: "handle", url: handleIconUrl(fox) });
    const icon = resolveChatAgentIcon(owner);
    expect(icon).toEqual({ mark: "work-owner" });
    const html = renderToStaticMarkup(<ChatAgentAvatar icon={icon} />);
    expect(html).toMatch(/<svg[^>]+data-agent-mark="work-owner"/);
    expect(html).not.toContain("<img");
  });

  it("uses origami handle icons for project chats, custom assistants, and workers, with provider fallback", () => {
    const projectChat = {
      kind: "project",
      conversationId: "proj-1",
      handle: fox,
    } as unknown as OrchestrationChat;
    expect(resolveChatAgentIcon(projectChat)).toEqual({
      url: handleIconUrl(fox),
      mark: "handle",
    });

    const assistantChat = {
      kind: "relay",
      customAgentId: "asst-1",
      conversationId: "asst-chat",
    } as unknown as OrchestrationChat;
    const customAgents = [{ id: "asst-1", handle: star }] as unknown as CustomAgentSummary[];
    expect(resolveChatAgentIcon(assistantChat, customAgents)).toEqual({
      url: handleIconUrl(star),
      mark: "handle",
    });

    const noHandleChat = {
      kind: "project",
      conversationId: "legacy",
      run: { agent: "Codex" },
    } as unknown as OrchestrationChat;
    const codex = agentLogoSource("Codex");
    expect(resolveChatAgentIcon(noHandleChat)).toEqual({
      url: codex.url,
      mark: "provider",
      provider: "codex",
    });

    const workerWithHandle = {
      record: { id: "w1", agent: "claude", handle: fox },
    } as unknown as DesktopRun;
    expect(resolveWorkerAgentIcon(workerWithHandle)).toEqual({
      url: handleIconUrl(fox),
      mark: "handle",
    });

    const workerFallback = {
      record: { id: "w2", agent: "codex" },
    } as unknown as DesktopRun;
    expect(resolveWorkerAgentIcon(workerFallback)).toEqual({
      url: codex.url,
      mark: "provider",
      provider: "codex",
    });
  });

  it("compares icons by value and renders decorative avatar markup", () => {
    const a = { url: "/fox.svg", mark: "handle" as const };
    const b = { url: "/fox.svg", mark: "handle" as const };
    const c = { url: "/codex.svg", mark: "provider" as const, provider: "codex" };
    expect(sameChatAgentIcon(undefined, undefined)).toBe(true);
    expect(sameChatAgentIcon(a, undefined)).toBe(false);
    expect(sameChatAgentIcon(a, b)).toBe(true);
    expect(sameChatAgentIcon(a, c)).toBe(false);

    const html = renderToStaticMarkup(<ChatAgentAvatar icon={c} />);
    expect(html).toContain('class="chat-agent-avatar" aria-hidden="true"');
    expect(html).toContain('class="chat-agent-icon agent-logo agent-logo-codex"');
    expect(html).toContain('data-agent-mark="provider"');
  });

  it("assigns one top-left byline row per agent turn across steps, live replies, and saved messages", () => {
    const items: TimelineItem[] = [
      { kind: "saved", id: "saved:1", message: { id: "1", role: "human", at: "", text: "Hi" } },
      {
        kind: "saved",
        id: "saved:2",
        message: { id: "2", role: "assistant", at: "", text: "Hello" },
      },
      {
        kind: "saved",
        id: "saved:3",
        message: { id: "3", role: "assistant", at: "", text: "Second saved" },
      },
      { kind: "prompt", id: "t1:p", index: 0, block: { key: "0", type: "prompt", text: "One" } },
      { kind: "steps", id: "t1:s", steps: [], live: false },
      {
        kind: "reply",
        id: "t1:m0",
        index: 1,
        at: undefined,
        block: { key: "1", type: "message", text: "First reply" },
      },
      {
        kind: "reply",
        id: "t1:m1",
        index: 2,
        at: undefined,
        block: { key: "2", type: "message", text: "Continuation in same turn" },
      },
      { kind: "prompt", id: "t2:p", index: 3, block: { key: "3", type: "prompt", text: "Two" } },
      {
        kind: "reply",
        id: "t2:m0",
        index: 4,
        at: undefined,
        block: { key: "4", type: "message", text: "Live 0-step reply" },
      },
      {
        kind: "reply",
        id: "t3:m0",
        index: 5,
        at: undefined,
        block: { key: "5", type: "message", text: "Automatic turn reply without prompt row" },
      },
    ];
    expect([...agentTurnBylineIds(items)]).toEqual([
      "saved:2",
      "saved:3",
      "t1:s",
      "t2:m0",
      "t3:m0",
    ]);
    const signatures = agentTurnSignatures(items);
    expect(signatures.get("saved:2")).toBeUndefined();
    expect(signatures.get("t1:s")).toEqual({
      text: "First reply\n\nContinuation in same turn",
      at: undefined,
    });
    expect(signatures.get("t2:m0")).toEqual({
      text: "Live 0-step reply",
      at: undefined,
    });
  });
});
