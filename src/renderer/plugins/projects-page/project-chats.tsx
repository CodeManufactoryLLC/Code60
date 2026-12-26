import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";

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

/** A project's chats, each a row that opens it; a project that is not open offers to open it. */
export function ProjectChats({
  chats,
  onOpen,
  onLoad,
}: {
  chats: readonly ProjectChat[] | undefined;
  onOpen(id: string): void;
  /** Opens the project. */
  onLoad(): void;
}) {
  if (!chats)
    return (
      <div className="project-chats-closed">
        <p className="project-tab-line" role="status">
          This project is not open
        </p>
        <Button kind="tertiary" size="md" onClick={onLoad}>
          Open
        </Button>
      </div>
    );
  if (chats.length === 0)
    return (
      <p className="project-tab-line" role="status">
        No chats yet
      </p>
    );
  return (
    <TableContainer title="Chats" className="project-chats">
      <Table size="md" aria-label="Chats">
        <TableHead>
          <TableRow>
            <TableHeader scope="col">Chat</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {chats.map((chat) => (
            <TableRow key={chat.id}>
              <TableCell>
                <Button
                  className="project-chat-title"
                  kind="ghost"
                  size="sm"
                  onClick={() => onOpen(chat.id)}
                >
                  {chat.title}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
