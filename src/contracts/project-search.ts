import { z } from "zod";
import { parseValue } from "./index.js";
import { SEARCH_QUERY_LIMIT, type SearchSummarySource } from "./search-summary.js";

z.config({ jitless: true });

const identity = {
  requestId: z.string().uuid(),
  databaseEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
};
const projectSearchIdentitySchema = z.strictObject(identity);
/**
 * Result types, in the order the Search view lists them. Thinking is its own type so streamed
 * reasoning never crowds out answers.
 */
export const SEARCH_SCOPES = [
  "conversations",
  "memories",
  "files",
  "help",
  "projects",
  "thinking",
] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];
/** The types a Search view starts with: every type but Thinking. */
export const DEFAULT_SEARCH_SCOPES: readonly SearchScope[] = [
  "conversations",
  "memories",
  "files",
  "help",
  "projects",
];
export const SEARCH_SCOPE_KINDS = {
  conversations: ["run", "prompt", "message"],
  memories: ["memory"],
  files: ["file"],
  help: ["help"],
  projects: ["project"],
  thinking: ["thought"],
} as const satisfies Record<SearchScope, readonly SearchSummarySource["kind"][]>;
/** A selection of result types in list order with no repeats, so the order of checking never matters. */
export function normalizeSearchScopes(scopes: readonly SearchScope[]): SearchScope[] {
  return SEARCH_SCOPES.filter((scope) => scopes.includes(scope));
}
/** Evidence kinds that belong to one saved conversation and collapse into one result. */
export const CONVERSATION_KINDS: readonly SearchSummarySource["kind"][] = [
  "run",
  "prompt",
  "message",
  "thought",
];
/** The selected result types (none is allowed and matches no rows) and the order of the rows. */
const view = {
  scopes: z.array(z.enum(SEARCH_SCOPES)).max(SEARCH_SCOPES.length).transform(normalizeSearchScopes),
  sort: z.enum(["relevance", "newest"]),
};
const projectSearchQuerySchema = z.strictObject({
  ...identity,
  ...view,
  query: z
    .string()
    .max(SEARCH_QUERY_LIMIT)
    .refine((value) => !!value.trim(), "Enter a search query"),
});
/** Changing the selected types or the sort reads the submitted search again; it never rescans projects. */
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
  /** The selected result types these rows come from, in list order. */
  scopes: SearchScope[];
  sort: "relevance" | "newest";
  results: ProjectSearchResult[];
  nextCursor: string | null;
  /** Distinct result rows across the selected types; a conversation in two of them counts once. */
  total: number;
  /** Result rows of each type alone, for the Result type entries. */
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
}
