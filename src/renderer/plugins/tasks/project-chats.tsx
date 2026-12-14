import { ContainedList, ContainedListItem } from "@carbon/react";

/** One of a project's chats, as the chat history names it. */
export interface ProjectChat {
  id: string;
  title: string;
}

/** The window's chats, as the Projects page lists and opens a project's. */
export interface ProjectChatsApi {
  /** The project's chats, named by its stored ID; undefined while the project is not open. */
  list(projectId: string): readonly ProjectChat[] | undefined;
  /** Opens a chat by its ID. */
  open(id: string): void;
}

/** A project's chats, each a row that opens it; a project that is not open says so. */
export function ProjectChats({
  chats,
  onOpen,
}: {
  chats: readonly ProjectChat[] | undefined;
  onOpen(id: string): void;
}) {
  if (!chats)
    return (
      <p className="project-tab-line" role="status">
        This project is not open
      </p>
    );
  if (chats.length === 0)
    return (
      <p className="project-tab-line" role="status">
        No chats yet
      </p>
    );
  return (
    <ContainedList label="Chats" kind="on-page" className="project-chats">
      {chats.map((chat) => (
        <ContainedListItem key={chat.id} onClick={() => onOpen(chat.id)}>
          {chat.title}
        </ContainedListItem>
      ))}
    </ContainedList>
  );
}
