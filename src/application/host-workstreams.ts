import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { isOwnerAddress, type OwnerAddress } from "../bridge/index.js";
import type { ChatMail, ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import type { HostChatsPorts } from "./host-chats.js";
import { BRIEF_MAIL, isBriefMail, postAutomatic } from "./mail/post.js";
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

type OpenProjects = Pick<HostChatsPorts["projects"], "all" | "run">;

/** An open project's Work Owner of a workstream, with that project. */
function openOwner(projects: OpenProjects, { project, id }: { project: string; id: string }) {
  const owner = projects
    .all()
    .find((entry) => !entry.closed && entry.state.workspace?.dir === project);
  return { owner, session: owner && workstreamOwner(owner.state.conversations.sessions, id) };
}

/**
 * Posts to a workstream's Work Owner through `operation`, which gets its address and its chats'
 * mailbox. `free` is true when nothing else waits for it, so the post is its next turn. Undefined
 * when its project is not open or its chat has not started.
 */
export function postToOwner<T>(
  projects: OpenProjects,
  workstream: { project: string; id: string },
  operation: (to: OwnerAddress, mail: Pick<ChatMail, "post" | "list">, free: boolean) => T,
): T | undefined {
  const { owner, session } = openOwner(projects, workstream);
  const to = session && chatMailAddresses(session).find(isOwnerAddress);
  if (!owner || !session || !to) return undefined;
  return projects.run(owner, () => {
    const { conversations } = owner.state;
    const mail = conversations.chatMail();
    const free =
      mail.open(session).length === 0 &&
      !session.restored &&
      session.chat?.runs()[0]?.status === "idle";
    const result = operation(to, mail, free);
    conversations.scheduleUpdates();
    return result;
  });
}

/** Stop also takes back a brief that is asked for or being written, so it is not tried again. */
export function withdrawBrief(session: ChatSession, conversations: ConversationCoordinator): void {
  if (!session.workstream) return;
  try {
    const mail = conversations.chatMail();
    for (const row of mail.open(session).filter(isBriefMail)) mail.settle(row.id);
  } catch {
    // A mailbox that cannot be used holds no brief, and must not keep the person from stopping.
  }
}

/** Archiving a workstream closes its Work Owner and stops everything it started (REQ-1.6). */
export function workstreamChats(
  ports: Pick<HostChatsPorts, "withProject" | "exclusive" | "projects" | "chatTools" | "changed">,
  chats: {
    saveChat(session: ChatSession): Promise<void>;
    closeMcpGateway(s: ChatSession): Promise<void>;
  },
): WorkstreamChats {
  return {
    turns: (project, id) => {
      const { owner, session } = openOwner(ports.projects, { project, id });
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
      postToOwner(ports.projects, { project, id }, (to, mail) =>
        postAutomatic("workstream.event", to, { text, key: `workstream:${key}` }, mail),
      );
    },
    wake: (projectId, project, id, key, text) =>
      ports.withProject(
        projectId,
        async () =>
          !!postToOwner(ports.projects, { project, id }, (to, mail) =>
            postAutomatic("workstream.event", to, { text, key: `workstream:${key}` }, mail),
          ),
      ),
    brief: (project, id, text) =>
      postToOwner(ports.projects, { project, id }, (to, mail) => {
        const asked = mail.list(to, ["waiting", "in_turn"]).some(isBriefMail);
        if (!asked)
          postAutomatic(
            "workstream.brief",
            to,
            { text, key: `${BRIEF_MAIL}${randomUUID()}` },
            mail,
          );
        return true;
      }) ?? false,
    briefing: (project, id) => {
      const { owner, session } = openOwner(ports.projects, { project, id });
      if (!owner || !session) return null;
      try {
        const row = ports.projects.run(owner, () =>
          owner.state.conversations.chatMail().open(session).find(isBriefMail),
        );
        // It waits while the Work Owner is in another turn, which can take many minutes.
        return row ? (row.state === "in_turn" ? "writing" : "waiting") : null;
      } catch {
        // The mailbox reports its own failure; the workstream is still listed.
        return null;
      }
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
