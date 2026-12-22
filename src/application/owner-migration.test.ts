import { describe, expect, it } from "vitest";
import type { OwnerAddress } from "../bridge/index.js";
import { agentActor } from "../core/index.js";
import {
  deriveOwner,
  type OwnerDirectory,
  ownerDirectory,
  runOwnerResolver,
} from "./owner-migration.js";

const application = new Map<string, OwnerAddress>([
  ["relay-run", "relay"],
  ["relay-conversation", "relay"],
  ["helper-run", "assistant:helper"],
  ["helper-conversation", "assistant:helper"],
]);
// Project chats as the loaded projects hold them: a live one, a saved one and one never run.
const sessions = [
  { chat: { runs: () => [{ id: "chat-7" }] }, chatDirectory: "/chats/folder-7" },
  { saved: { runId: "chat-8", directoryId: "folder-8" } },
  { saved: { runId: null } },
];
const known = ownerDirectory(application, [{ state: { conversations: { sessions } } }]);
if (!known) throw new Error("The directory should be ready");
const empty: OwnerDirectory = { conversations: new Map() };

describe("deriveOwner for records saved before owners (REQ-2.1, REQ-2.2)", () => {
  it("is not ready until Relay's conversation is open", () => {
    expect(ownerDirectory(undefined, [{ state: { conversations: { sessions } } }])).toBeUndefined();
  });

  it("gives a worker the conversation that dispatched it", () => {
    const relayWorker = {
      owner: "relay" as const,
      firstPromptSender: { from: agentActor("relay", "relay-conversation") },
    };
    expect(deriveOwner(relayWorker, empty)).toBe("relay");
    const assistantWorker = {
      owner: "relay" as const,
      firstPromptSender: { from: agentActor("assistant", "helper-conversation") },
    };
    expect(deriveOwner(assistantWorker, known)).toBe("assistant:helper");
  });

  it("gives a project chat's worker that chat, named by its folder", () => {
    const worker = (id: string) => ({
      firstPromptSender: { from: agentActor("chat", id) },
    });
    expect(deriveOwner(worker("folder-7"), known)).toBe("chat:chat-7");
    expect(deriveOwner(worker("folder-8"), known)).toBe("chat:chat-8");
    expect(deriveOwner(worker("gone-folder"), known)).toBeUndefined();
    // A chat's worker never takes Relay's or an assistant's address.
    expect(deriveOwner(worker("relay-run"), known)).toBeUndefined();
  });

  it("resolves older worker runs only once the directory is known", () => {
    const record = { firstPromptSender: { from: agentActor("chat", "folder-7") } };
    expect(runOwnerResolver(() => undefined)(record)).toBeUndefined();
    expect(runOwnerResolver(() => known)(record)).toBe("chat:chat-7");
  });

  it("leaves a worker with nothing to go on to the person", () => {
    const unknownAssistant = {
      owner: "relay" as const,
      firstPromptSender: { from: agentActor("assistant", "gone-conversation") },
    };
    expect(deriveOwner(unknownAssistant, known)).toBeUndefined();
    expect(deriveOwner({ owner: "relay" }, known)).toBeUndefined();
    expect(deriveOwner({}, known)).toBeUndefined();
  });

  it("never derives an address that is not one", () => {
    const long = "x".repeat(200);
    const invalid = ownerDirectory(application, [
      {
        state: {
          conversations: { sessions: [{ saved: { runId: long, directoryId: "folder-9" } }] },
        },
      },
    ]);
    if (!invalid) throw new Error("The directory should be ready");
    const worker = { firstPromptSender: { from: agentActor("chat", "folder-9") } };
    expect(deriveOwner(worker, invalid)).toBeUndefined();
    expect([...invalid.conversations.keys()]).toEqual([...application.keys()]);
  });
});
