/**
 * What a window shows, read from an application host the way the interface reads it. The
 * backend keeps no selected project or chat, so tests name the project and chat they mean.
 */
import type { ApplicationHost } from "../../src/application/controller.js";
import type { DetailPayload } from "../../src/bridge/details.js";
import type { Snapshot as HostSnapshot, OrchestrationChat } from "../../src/bridge/index.js";

type Snapshot = Pick<HostSnapshot, "chats">;

/** Relay's own chat, or a custom assistant's. */
export function relayChat(snapshot: Snapshot, customAgentId?: string): OrchestrationChat {
  const chat = snapshot.chats.find(
    (entry) => entry.kind === "relay" && entry.customAgentId === customAgentId,
  );
  if (!chat) throw new Error("Relay's chat is not listed");
  return chat;
}

/** A project's chat with this run ID, or its unarchived chat opened most recently. */
export function projectChat(
  snapshot: Snapshot,
  projectId: string | undefined,
  runId?: string,
): OrchestrationChat | undefined {
  const own = snapshot.chats.filter(
    (chat) => chat.kind === "project" && chat.projectId === projectId,
  );
  if (runId) return own.find((chat) => chat.run?.id === runId);
  return own
    .filter((chat) => !chat.archived)
    .reduce<OrchestrationChat | undefined>(
      (latest, chat) =>
        !latest || (chat.selectedAt ?? 0) > (latest.selectedAt ?? 0) ? chat : latest,
      undefined,
    );
}

/** A project's view, read as its detail stream sends it, without starting its polling. */
export function projectView(host: ApplicationHost, projectId: string) {
  const databaseEpoch = host.snapshot().databaseEpoch as number;
  // biome-ignore lint/complexity/useLiteralKeys: Read a project's detail as a subscribed window does, without starting the polling a subscription starts.
  const payload: DetailPayload = host["snapshots"]
    .detailSource({ kind: "project", projectId, databaseEpoch }, "test-view")
    .read(true);
  if (payload.kind !== "project") throw new Error("Not a project view");
  return payload;
}
