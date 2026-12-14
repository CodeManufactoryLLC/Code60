import { useEffect, useRef, useState } from "react";
import type { OrchestrationChat, OrchestrationChatAction } from "../bridge/index.js";
import { AskAssistant } from "./ask-assistant.js";
import { Button as AppButton } from "./carbon/button.js";
import { isSelectedConversation } from "./chats.js";
import type { ShownSnapshot } from "./shown-view.js";
import { type AssistantChatContext, assistantChat } from "./spec-chat.js";

/** The workflow assistant's name in the Ask drawer. */
export const WORKFLOW_ASSISTANT = "Workflow assistant";

/** The assistant chat of the workflow `workflowId`, unarchived: the current chat when it is one. */
export function workflowChatFor(
  snapshot: Pick<ShownSnapshot, "chat" | "chats"> | undefined,
  workflowId: string,
): OrchestrationChat | undefined {
  const matches = (chat: OrchestrationChat | undefined) =>
    !!chat && chat.workflow?.id === workflowId && chat.kind !== "relay" && !chat.archived;
  if (matches(snapshot?.chat)) return snapshot?.chat;
  return snapshot?.chats.find(matches);
}

/** The known project whose folder is the workflow's repository; its chats can reach the workflow. */
export function workflowProjectId(
  snapshot: Pick<ShownSnapshot, "knownProjects"> | undefined,
  repository: string,
): string | undefined {
  return snapshot?.knownProjects?.find((project) => project.path === repository && !project.unsaved)
    ?.id;
}

/** The `new` request that starts a workflow's assistant chat in the workflow's project. */
export const newWorkflowChat = (
  projectId: string,
  workflowId: string,
): OrchestrationChatAction => ({
  type: "new",
  projectId,
  workflow: { id: workflowId },
});

/**
 * The open workflow's assistant: a chat of the workflow's project that knows which workflow it is
 * for and can read, answer, steer, pause, resume and stop it. It shows in the Ask drawer.
 */
export function WorkflowAssistant({
  context,
  workflow,
  active,
}: {
  context: AssistantChatContext;
  workflow: { id: string; repository: string };
  active: boolean;
}) {
  const { state, navigation } = context;
  const snapshot = state?.snapshot;
  const chat = workflowChatFor(snapshot, workflow.id);
  const selected = !!chat && isSelectedConversation(chat, snapshot?.chat);
  const [failed, setFailed] = useState(false);
  const asked = useRef<string | null>(null);
  const chatId = chat?.run?.id;

  // Opening a workflow opens its chat. Each chat is asked for once, so a refusal does not loop.
  useEffect(() => {
    if (!active || selected || !chatId || asked.current === chatId) return;
    asked.current = chatId;
    void navigation
      .chatAction({ type: "show", id: chatId }, { stayOnPage: true })
      .then((opened) => setFailed(!opened));
  }, [active, selected, chatId, navigation]);

  return (
    <AskAssistant label={WORKFLOW_ASSISTANT} active={active}>
      <WorkflowChatBar context={context} workflow={workflow} active={active} failed={failed} />
    </AskAssistant>
  );
}

/** The workflow assistant in the Ask drawer: the workflow's chat, or a way to start one. */
function WorkflowChatBar({
  context,
  workflow,
  active,
  failed,
}: {
  context: AssistantChatContext;
  workflow: { id: string; repository: string };
  active: boolean;
  failed: boolean;
}) {
  const { state, navigation } = context;
  const snapshot = state?.snapshot;
  if (!snapshot) return null;
  const chat = workflowChatFor(snapshot, workflow.id);
  if (!chat) {
    const projectId = workflowProjectId(snapshot, workflow.repository);
    return (
      <section className="specs-chat-start">
        {projectId ? (
          <AppButton
            variant="primary"
            disabled={navigation.pending}
            onClick={() =>
              void navigation.chatAction(newWorkflowChat(projectId, workflow.id), {
                stayOnPage: true,
              })
            }
          >
            Start workflow chat
          </AppButton>
        ) : (
          <p>Open this workflow's project on the Projects page to chat with its assistant.</p>
        )}
      </section>
    );
  }
  if (!isSelectedConversation(chat, snapshot.chat))
    return (
      <section className="specs-chat-start">
        <p>{failed ? "Could not open the workflow's chat." : "Opening the workflow's chat…"}</p>
      </section>
    );
  return assistantChat(context, chat, active);
}
