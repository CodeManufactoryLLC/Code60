import { basename } from "node:path";
import { isOwnerAddress } from "../bridge/index.js";
import type { ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import type { HostChatsPorts } from "./host-chats.js";
import { postAutomatic } from "./mail/post.js";
import { chatMailAddresses } from "./mailbox-chat-receiver.js";
import type { WorkstreamChats } from "./plugins/index.js";

/** The project's Work Owner of a workstream: its open one, else its closed one. */
function workstreamOwner(sessions: readonly ChatSession[], id: string): ChatSession | undefined {
  const owners = sessions.filter((session) => session.workstream?.id === id);
  return owners.find((session) => !session.archived) ?? owners[0];
}

/** Shows the Work Owner a workstream already has, open again if it was closed. */
export async function reopenOwner(
  conversations: ConversationCoordinator,
  id: string,
  save: (session: ChatSession) => Promise<void>,
): Promise<ChatSession | undefined> {
  const owner = workstreamOwner(conversations.sessions, id);
  if (!owner) return undefined;
  owner.archived = false;
  await save(owner);
  conversations.current = owner;
  return owner;
}

/** What a person said to a subagent directly, kept for its Work Owner's next turn (REQ-2.4). */
export function noteDirectMessage(
  sessions: readonly ChatSession[],
  generation: number | undefined,
  runId: string,
  text: string,
): ChatSession | undefined {
  const owner = sessions.find((session) => session.chatGeneration === generation);
  if (!owner?.workstream) return undefined;
  owner.directNotes = [...owner.directNotes, { runId, text: text.slice(0, 4_000) }].slice(-20);
  return owner;
}

/**
 * The direct messages the chat's coming turn is told about. Each is told in one turn: once a turn
 * has carried it, the next one drops it.
 */
export function takeDirectNotes(session: ChatSession, turn: number) {
  session.directNotes = session.directNotes
    .filter((note) => note.turn === undefined || note.turn >= turn)
    .map((note) => ({ ...note, turn }));
  return session.directNotes;
}

/** Archiving a workstream closes its Work Owner and stops everything it started (REQ-1.6). */
export function workstreamChats(
  ports: Pick<HostChatsPorts, "withProject" | "exclusive" | "projects" | "chatTools" | "changed">,
  chats: {
    saveChat(session: ChatSession): Promise<void>;
    closeMcpGateway(s: ChatSession): Promise<void>;
  },
): WorkstreamChats {
  const loaded = (project: string, id: string) => {
    const owner = ports.projects
      .all()
      .find((entry) => !entry.closed && entry.state.workspace?.dir === project);
    const session = owner && workstreamOwner(owner.state.conversations.sessions, id);
    return { owner, session };
  };
  return {
    turns: (project, id) => {
      const { owner, session } = loaded(project, id);
      if (!owner || !session) return { conversationIds: [], running: [] };
      const chatId = session.chatDirectory
        ? basename(session.chatDirectory)
        : session.saved?.directoryId;
      return {
        conversationIds: chatId ? [chatId] : [],
        running: ports.projects.run(owner, () => owner.state.conversations.runningTurns(session)),
      };
    },
    limitsChanged: (project) => {
      for (const owner of ports.projects.all())
        if (!owner.closed && owner.state.workspace?.dir === project)
          ports.projects.run(owner, () => owner.state.conversations.scheduleUpdates());
    },
    notify: (project, id, key, text) => {
      const { owner, session } = loaded(project, id);
      const to = session && chatMailAddresses(session).find(isOwnerAddress);
      if (!owner || !to) return;
      ports.projects.run(owner, () => {
        postAutomatic(
          "workstream.event",
          to,
          { text, key: `workstream:${key}` },
          owner.state.conversations.chatMail(),
        );
        owner.state.conversations.scheduleUpdates();
      });
    },
    archived: (projectId, id) =>
      ports.withProject(projectId, () =>
        // Loading a project does not enter it: a plugin's request arrives outside any project.
        ports.projects.run(ports.projects.byId(projectId), () =>
          ports.exclusive(async () => {
            const { conversations } = ports.projects.current.state;
            const session = workstreamOwner(conversations.sessions, id);
            if (!session) return;
            session.archived = true;
            await chats.saveChat(session);
            conversations.pause(session);
            const stopped = await Promise.allSettled([
              ports.chatTools.stopWorkers(session),
              chats.closeMcpGateway(session),
              session.chat?.shutdown(),
            ]);
            if (conversations.current === session)
              conversations.current =
                conversations.sessions.find((entry) => !entry.archived) ?? session;
            ports.changed();
            if (stopped.some((result) => result.status === "rejected"))
              throw new Error("The workstream is archived, but some agents could not be stopped.");
          }),
        ),
      ),
  };
}
