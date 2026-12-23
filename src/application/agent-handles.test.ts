import { describe, expect, it } from "vitest";
import type { AgentHandle } from "../bridge/index.js";
import { assignAgentHandle } from "./agent-handles.js";
import type { Projects } from "./host-project-state.js";

describe("assignAgentHandle", () => {
  it("avoids collisions across loaded project chats, project workers, and Relay workers", () => {
    const chatHandle: AgentHandle = {
      name: "humble-dragonfly",
      animal: "dragonfly",
      color: "red",
    };
    const workerHandle: AgentHandle = {
      name: "calm-fox",
      animal: "fox",
      color: "blue",
    };
    const relayWorkerHandle: AgentHandle = {
      name: "wise-swan",
      animal: "swan",
      color: "green",
    };

    const projects = {
      all: () => [
        {
          state: {
            conversations: { sessions: [{ handle: chatHandle }] },
            history: [{ record: { handle: workerHandle } }],
          },
        },
      ],
    } as unknown as Projects;

    const relay = {
      workerSnapshot: () => ({
        runs: [{ record: { handle: relayWorkerHandle } }],
      }),
    } as unknown as Parameters<typeof assignAgentHandle>[1];

    const assigned = assignAgentHandle(projects, relay);
    expect(assigned).not.toEqual(chatHandle);
    expect(assigned).not.toEqual(workerHandle);
    expect(assigned).not.toEqual(relayWorkerHandle);
  });
});
