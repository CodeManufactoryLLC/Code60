import type { PluginMigrations, PluginStore } from "./plugins/store.js";

// Local until the route table lands in `src/contracts/agent-routes.ts`: switch `kind` to its
// `MessageKind` and the addresses to its address type when the AgentMessages service is added.
type AgentMessageKind = "request" | "question" | "notice";
type AgentMessageState = "open" | "answered" | "closed";

/**
 * One message between agents. A reply is a record of its own that names its message. Export it
 * when the AgentMessages service needs the name.
 */
interface AgentMessageRecord {
  id: string;
  project: string;
  /** Formatted addresses, as the route table writes them. */
  from: string;
  to: string;
  kind: AgentMessageKind;
  text: string;
  state: AgentMessageState;
  /** Set on a reply: the message it answers. */
  repliesTo?: string;
  /** The one reply accepted for this message. */
  answeredBy?: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  answeredAt?: number;
  deliveredAt?: number;
}

/** What a caller supplies; every record starts open and undelivered. */
export type NewAgentMessage = Pick<
  AgentMessageRecord,
  "id" | "project" | "from" | "to" | "kind" | "text" | "repliesTo" | "createdAt"
>;

/** Agent messages live in the connected database, so they outlast a restart. */
export const AGENT_MESSAGES_MIGRATIONS: PluginMigrations = {
  plugin: "agent-messages",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_agent_messages (" +
      "id TEXT PRIMARY KEY, project TEXT NOT NULL, from_address TEXT NOT NULL, " +
      "to_address TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, " +
      "replies_to TEXT, answered_by TEXT, created_at INTEGER NOT NULL, answered_at INTEGER, " +
      "delivered_at INTEGER);" +
      "CREATE INDEX IF NOT EXISTS code60_agent_messages_state " +
      "ON code60_agent_messages (state, to_address);" +
      "CREATE INDEX IF NOT EXISTS code60_agent_messages_undelivered " +
      "ON code60_agent_messages (created_at) WHERE delivered_at IS NULL",
  ],
};

export interface AgentMessageStore {
  /** Writes a new record as open and undelivered; throws when the id is taken. */
  insert(message: NewAgentMessage): AgentMessageRecord;
  get(id: string): AgentMessageRecord | undefined;
  /**
   * Records that the receiver's turn took the message. A notice or a reply needs no answer, so
   * delivery closes it; a request or question stays open. False when it was already delivered
   * or does not exist.
   */
  markDelivered(id: string, at: number): boolean;
  /**
   * Records `replyId` as the one reply to the message and marks it answered. False when it
   * already has a reply or does not exist, so a second reply is never accepted.
   */
  markAnswered(id: string, replyId: string, at: number): boolean;
  /**
   * Requests and questions still waiting for a reply that `address` sent or received, oldest
   * first; in one project when `project` is given.
   */
  openFor(address: string, project?: string): AgentMessageRecord[];
  /** Every record no receiver has taken yet, in any project, oldest first. */
  undelivered(): AgentMessageRecord[];
}

const COLUMNS =
  "id, project, from_address AS fromAddress, to_address AS toAddress, kind, text, state, " +
  "replies_to AS repliesTo, answered_by AS answeredBy, created_at AS createdAt, " +
  "answered_at AS answeredAt, delivered_at AS deliveredAt";
/** Insertion order breaks a tie between records made in the same millisecond. */
const OLDEST_FIRST = "ORDER BY created_at, rowid";

const optional = <K extends string, V>(key: K, value: unknown, read: (value: unknown) => V) =>
  (value === null || value === undefined ? {} : { [key]: read(value) }) as { [P in K]?: V };

const readRecord = (row: Record<string, unknown>): AgentMessageRecord => ({
  id: String(row.id),
  project: String(row.project),
  from: String(row.fromAddress),
  to: String(row.toAddress),
  kind: String(row.kind) as AgentMessageKind,
  text: String(row.text),
  state: String(row.state) as AgentMessageState,
  ...optional("repliesTo", row.repliesTo, String),
  ...optional("answeredBy", row.answeredBy, String),
  createdAt: Number(row.createdAt),
  ...optional("answeredAt", row.answeredAt, Number),
  ...optional("deliveredAt", row.deliveredAt, Number),
});

/** Agent messages in the connected database. */
export function agentMessageStore(store: PluginStore): AgentMessageStore {
  const get = (id: string) => {
    const row = store.get(`SELECT ${COLUMNS} FROM code60_agent_messages WHERE id = ?`, id);
    return row ? readRecord(row) : undefined;
  };
  return {
    insert: (message) => {
      store.run(
        "INSERT INTO code60_agent_messages (id, project, from_address, to_address, kind, text, " +
          "state, replies_to, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)",
        message.id,
        message.project,
        message.from,
        message.to,
        message.kind,
        message.text,
        message.repliesTo ?? null,
        message.createdAt,
      );
      const { repliesTo, ...rest } = message;
      return { ...rest, state: "open", ...(repliesTo === undefined ? {} : { repliesTo }) };
    },
    get,
    markDelivered: (id, at) =>
      store.run(
        "UPDATE code60_agent_messages SET delivered_at = ?, state = CASE " +
          "WHEN state = 'open' AND (kind = 'notice' OR replies_to IS NOT NULL) THEN 'closed' " +
          "ELSE state END WHERE id = ? AND delivered_at IS NULL",
        at,
        id,
      ) > 0,
    markAnswered: (id, replyId, at) =>
      store.run(
        "UPDATE code60_agent_messages SET state = 'answered', answered_by = ?, answered_at = ? " +
          "WHERE id = ? AND answered_by IS NULL",
        replyId,
        at,
        id,
      ) > 0,
    openFor: (address, project) =>
      store
        .all(
          `SELECT ${COLUMNS} FROM code60_agent_messages WHERE state = 'open' ` +
            "AND kind <> 'notice' AND replies_to IS NULL " +
            "AND (to_address = ? OR from_address = ?) AND (? IS NULL OR project = ?) " +
            OLDEST_FIRST,
          address,
          address,
          project ?? null,
          project ?? null,
        )
        .map(readRecord),
    undelivered: () =>
      store
        .all(
          `SELECT ${COLUMNS} FROM code60_agent_messages WHERE delivered_at IS NULL ${OLDEST_FIRST}`,
        )
        .map(readRecord),
  };
}
