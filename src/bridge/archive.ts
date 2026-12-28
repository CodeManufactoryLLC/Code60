import { z } from "zod";
import { parseValue } from "../contracts/index.js";

z.config({ jitless: true });

/**
 * Every kind of item Code60 can archive. The Archive page lists, restores and deletes each kind
 * through one source per kind (`HostArchive`); a new archivable kind adds an entry here and a
 * source there, and the page needs nothing else.
 */
const ARCHIVE_KINDS = ["chat", "campaign", "assistant", "side-chat"] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

/** How the Archive page names each kind. */
export const ARCHIVE_KIND_LABELS: Record<ArchiveKind, string> = {
  chat: "Chat",
  campaign: "Campaign",
  assistant: "Custom assistant",
  "side-chat": "Side chat",
};

/**
 * Kinds kept in the assistants' own catalog, outside any database: an assistant and a campaign's
 * side chat. Neither needs a database epoch of its own.
 */
export const isAgentArchiveKind = (kind: ArchiveKind): boolean =>
  kind === "assistant" || kind === "side-chat";

/** One archived item, from any project. */
export interface ArchivedItem {
  kind: ArchiveKind;
  /** Unique within its kind and project. */
  id: string;
  name: string;
  /** The known project it belongs to; null for an item that belongs to no project. */
  project: { id: string; path: string } | null;
  /** When it was archived, as an ISO time; null for items archived before times were kept. */
  archivedAt: string | null;
  /** The campaign it belongs to, when it belongs to one. */
  campaign?: { id: string; name: string; archived: boolean };
  /** Its project's folder no longer exists, so it cannot be restored. */
  folderMissing: boolean;
}

export interface ArchiveList {
  /** Newest archived first; items without a time come last. */
  items: ArchivedItem[];
  /** Places that could not be read; the items there are missing from the list. */
  problems: string[];
}

/** Where the person goes to see a restored item. */
export type ArchiveOpenTarget =
  | { kind: "conversation"; projectId: string; id: string }
  | { kind: "campaign"; projectId: string; campaignId: string }
  | { kind: "custom-agent"; id: string };

export interface ArchiveRestored {
  name: string;
  open: ArchiveOpenTarget;
}

export interface ArchiveDeleted {
  /** False when the person cancelled the confirmation: nothing changed. */
  deleted: boolean;
  /** What could not be removed, in plain words. Empty when everything went. */
  notRemoved: string[];
}

/** What the delete confirmation says (REQ-010): it names the item and cannot be undone. */
export function archiveDeleteText(item: Pick<ArchivedItem, "kind" | "name">): string {
  const also =
    item.kind === "campaign"
      ? " Its chats, assistants, workspace folder and its workers' worktrees are deleted too."
      : item.kind === "chat"
        ? " Its transcript and its workers' worktrees are deleted too."
        : item.kind === "side-chat"
          ? " Its chat history and its subagents' worktrees are deleted too."
          : "";
  return `${item.name} is deleted for good.${also} This cannot be undone. Nothing on GitHub changes.`;
}

const itemSchema = {
  kind: z.enum(ARCHIVE_KINDS),
  id: z.string().min(1).max(200),
  projectId: z.string().uuid().nullable(),
  /** Absent without a database: only assistants are archived then. */
  databaseEpoch: z.number().int().nonnegative().optional(),
};
const restoreSchema = z.strictObject({
  ...itemSchema,
  /** The person agreed to restore the item's archived campaign first (REQ-018). */
  withCampaign: z.boolean(),
});
const deleteSchema = z.strictObject(itemSchema);
export type ArchiveRestoreRequest = z.infer<typeof restoreSchema>;
export type ArchiveDeleteRequest = z.infer<typeof deleteSchema>;
export const parseArchiveRestore = (value: unknown): ArchiveRestoreRequest =>
  parseValue(restoreSchema, value);
export const parseArchiveDelete = (value: unknown): ArchiveDeleteRequest =>
  parseValue(deleteSchema, value);
