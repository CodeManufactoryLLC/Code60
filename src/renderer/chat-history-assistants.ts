import type { CustomAgent, CustomAgentRequest } from "../bridge/index.js";
import type { AssistantRef, ChatHistoryItem } from "./chat-history-model.js";

/** What a Custom Assistant's row offers in its Chats history menu. */
export type AssistantAction = "Edit" | "Archive" | "Restore";

/**
 * Custom Assistants are created and changed from Chats: the history's Custom Assistants group
 * starts one, and each assistant's row edits, archives or restores it.
 */
export interface AssistantManager {
  /** An assistant action or editor is in flight; the history's assistant actions wait. */
  pending: boolean;
  create(): void;
  /** Adds one to a workstream; `onCreated` hears of it once it is saved. */
  createIn(workstream: string, onCreated: (agent: CustomAgent) => void): void;
  run(action: AssistantAction, assistant: AssistantRef): void;
}

/** The actions a history row offers for its assistant; none for other rows and workers. */
export function assistantActions(item: ChatHistoryItem): AssistantAction[] {
  if (item.kind !== "custom-agent" || !item.assistant) return [];
  return item.assistant.archived ? ["Restore"] : ["Edit", "Archive"];
}

/** The request an assistant action sends. Edit reads the assistant first, for its editor. */
export function assistantRequest(
  action: AssistantAction,
  assistant: AssistantRef,
): CustomAgentRequest {
  switch (action) {
    case "Edit":
      return { type: "read", id: assistant.id };
    case "Archive":
      return { type: "archive", id: assistant.id, revision: assistant.revision };
    case "Restore":
      return { type: "restore", id: assistant.id, revision: assistant.revision };
  }
}

/** The error an assistant action shows when it fails. */
export function assistantFailure(action: AssistantAction): string {
  return {
    Edit: "Could not open the assistant.",
    Archive: "Could not archive the assistant.",
    Restore: "Could not restore the assistant.",
  }[action];
}

/** The history row a page id opening Chats on its assistants focuses: the group's New action. */
export const NEW_ASSISTANT_ID = "chat-history-new-assistant";

interface Frames {
  request(callback: () => void): number;
  cancel(frame: number): void;
}

/**
 * Moves focus to New Assistant once the history shows it. The history loads lazily, so this
 * looks again each frame for up to `attempts` frames; the returned function stops looking.
 */
export function focusNewAssistant(
  root: Pick<Document, "getElementById">,
  frames: Frames,
  attempts = 120,
): () => void {
  let frame: number | undefined;
  const look = (left: number) => {
    frame = undefined;
    const button = root.getElementById(NEW_ASSISTANT_ID);
    if (button) {
      button.scrollIntoView?.({ block: "nearest" });
      button.focus();
    } else if (left > 0) frame = frames.request(() => look(left - 1));
  };
  frame = frames.request(() => look(attempts - 1));
  return () => {
    if (frame !== undefined) frames.cancel(frame);
  };
}
