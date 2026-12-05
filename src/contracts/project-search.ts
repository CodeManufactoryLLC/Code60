import { z } from "zod";
import { parseValue } from "./index.js";
import { SEARCH_QUERY_LIMIT, type SearchSummarySource } from "./search-summary.js";

z.config({ jitless: true });

const identity = {
  requestId: z.string().uuid(),
  databaseEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
};
const projectSearchIdentitySchema = z.strictObject(identity);
/** Result tabs. Thinking is its own scope so streamed reasoning never crowds out answers. */
export const SEARCH_SCOPES = [
  "all",
  "conversations",
  "memories",
  "files",
  "help",
  "projects",
  "thinking",
] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];
export const SEARCH_SCOPE_KINDS = {
  all: ["project", "run", "prompt", "message", "file", "memory", "help"],
  conversations: ["run", "prompt", "message"],
  memories: ["memory"],
  files: ["file"],
  help: ["help"],
  projects: ["project"],
  thinking: ["thought"],
} as const satisfies Record<SearchScope, readonly SearchSummarySource["kind"][]>;
/** Evidence kinds that belong to one saved conversation and collapse into one result. */
export const CONVERSATION_KINDS: readonly SearchSummarySource["kind"][] = [
  "run",
  "prompt",
  "message",
  "thought",
];
const view = { scope: z.enum(SEARCH_SCOPES), sort: z.enum(["relevance", "newest"]) };
const projectSearchQuerySchema = z.strictObject({
  ...identity,
  ...view,
  query: z
    .string()
    .max(SEARCH_QUERY_LIMIT)
    .refine((value) => !!value.trim(), "Enter a search query"),
});
/** Switching scope or sort reads the submitted search again; it never rescans projects. */
const projectSearchPageSchema = z.strictObject({
  ...identity,
  ...view,
  cursor: z.string().uuid().optional(),
});
const projectSearchOpenSchema = z.strictObject({
  ...identity,
  sourceId: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ProjectSearchIdentity = z.infer<typeof projectSearchIdentitySchema>;
export type ProjectSearchQuery = z.infer<typeof projectSearchQuerySchema>;
export type ProjectSearchPageRequest = z.infer<typeof projectSearchPageSchema>;
export type ProjectSearchOpenRequest = z.infer<typeof projectSearchOpenSchema>;
export const parseProjectSearchIdentity = (value: unknown) =>
  parseValue(projectSearchIdentitySchema, value);
export const parseProjectSearchQuery = (value: unknown) =>
  parseValue(projectSearchQuerySchema, value);
export const parseProjectSearchPage = (value: unknown) =>
  parseValue(projectSearchPageSchema, value);
export const parseProjectSearchOpen = (value: unknown) =>
  parseValue(projectSearchOpenSchema, value);

export interface SearchProject {
  id: string;
  name: string;
  path: string;
}
export interface ProjectSearchSource extends SearchSummarySource {
  /** Null for sources that belong to no project: help and memories. */
  project: SearchProject | null;
  at: string;
  /** Short provenance shown beside the title, such as a memory's scope or a help access path. */
  label?: string;
  /** Stable identity of a source with no project: `help:<capability>` or `memory:<id>`. */
  ref?: string;
}
/** One result row. Saved conversations collapse every matching event into one row. */
export interface ProjectSearchResult extends ProjectSearchSource {
  conversation?: {
    title: string;
    matchCount: number;
    /** The best matches, in transcript order. */
    matches: ProjectSearchSource[];
  };
}
export interface ProjectSearchPage {
  requestId: string;
  scope: SearchScope;
  sort: "relevance" | "newest";
  results: ProjectSearchResult[];
  nextCursor: string | null;
  /** Result rows in this scope. */
  total: number;
  /** Result rows in every scope, for the scope tabs. */
  counts: Record<SearchScope, number>;
  partial: boolean;
  warnings: string[];
}
export interface ProjectSearchOpened {
  /** Main revision after committing source selection; renderer waits for this snapshot. */
  revision: number;
  projectId: string;
  databaseEpoch: number;
  source: ProjectSearchSource & { project: SearchProject };
  conversation: boolean;
  /** Archived chats stay read-only and are never restored merely by opening a result. */
  archived: boolean;
}
