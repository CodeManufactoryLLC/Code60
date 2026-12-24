import { describe, expect, it } from "vitest";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import {
  activityAttributes,
  activityLabel,
  activityTooltip,
  agentActivity,
  monitoredAgents,
} from "./agent-activity.js";

const run = (id: string, status: string, relay?: string) =>
  ({
    record: { id, status },
    ...(relay ? { relay: { conversationId: relay } } : {}),
  }) as unknown as DesktopRun;

const chat = {
  kind: "project",
  conversationId: "conv-1",
  run: { id: "chat-1", status: "idle", pending: [] },
  workers: ["w-running", "w-queued", "w-finished", "w-retired"],
  retiredWorkers: ["w-retired"],
} as unknown as OrchestrationChat;

describe("agent activity", () => {
  it("counts the agents a chat dispatched that are at work", () => {
    const runs = [
      run("chat-1", "running"),
      run("w-running", "running"),
      run("w-queued", "queued"),
      run("w-finished", "finished"),
      run("w-retired", "running"),
      run("w-relay", "running", "conv-1"),
      run("w-relay-waiting", "waiting", "conv-1"),
      run("w-other", "running", "conv-2"),
    ];
    expect(monitoredAgents(chat, runs)).toBe(3);
    expect(monitoredAgents(undefined, runs)).toBe(0);
  });

  it("names each activity, with its own turn first", () => {
    expect(activityLabel(agentActivity(true, 2))).toBe("Working");
    expect(activityLabel(agentActivity(false, 1))).toBe("Monitoring 1 agent");
    expect(activityLabel(agentActivity(false, 2))).toBe("Monitoring 2 agents");
    expect(activityLabel(agentActivity(false, 0))).toBeUndefined();
  });

  it("marks the diamond and joins the tooltip with a handle's name", () => {
    expect(activityAttributes(agentActivity(false, 0))).toEqual({});
    expect(activityAttributes(agentActivity(false, 3))).toEqual({
      "data-working": "",
      "data-activity": "monitoring",
    });
    expect(activityTooltip(agentActivity(true, 0), "calm-fox")).toBe("Working · calm-fox");
    expect(activityTooltip(agentActivity(false, 0), "calm-fox")).toBe("calm-fox");
    expect(activityTooltip(agentActivity(false, 0), undefined)).toBeUndefined();
  });
});
