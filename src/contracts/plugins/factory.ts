import { z } from "zod";
import type { PluginManifest } from "./plugin.js";
import { PROJECT_TASK_LIMIT } from "./tasks.js";

z.config({ jitless: true });

/**
 * The Factory (KB-ARCH-019): one per project, off until a person turns it on. It adds these
 * columns to the project's board and is the only thing that moves a task into one of them.
 */
export const FACTORY_COLUMNS = [
  { id: "factory-spec", name: "Spec" },
  { id: "factory-queued", name: "Queued" },
  { id: "factory-building", name: "Building" },
  { id: "factory-review", name: "In review" },
  { id: "factory-deploying", name: "Deploying" },
  { id: "factory-attention", name: "Needs attention" },
] as const;
export type FactoryColumnId = (typeof FACTORY_COLUMNS)[number]["id"];
export const FACTORY_COLUMN_IDS: readonly FactoryColumnId[] = FACTORY_COLUMNS.map(
  (column) => column.id,
);
export const isFactoryColumn = (id: string): id is FactoryColumnId =>
  (FACTORY_COLUMN_IDS as readonly string[]).includes(id);

/** Columns where a task waits on its spec; a spec change moves a task only between these. */
export const FACTORY_SPEC_COLUMNS: readonly FactoryColumnId[] = ["factory-spec", "factory-queued"];

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** A task and the spec written for it. */
export const factoryItemSchema = z.strictObject({
  taskId: z.string().uuid(),
  specId: z.string().uuid(),
  /** The spec revision a person fully approved; absent while the spec waits for approval. */
  approvedRevision: counter.min(1).optional(),
});
export type FactoryItem = z.infer<typeof factoryItemSchema>;

/** One project's Factory. `revision` is 0 until the Factory is first turned on. */
export const factorySchema = z.strictObject({
  enabled: z.boolean(),
  revision: counter,
  items: z.array(factoryItemSchema).max(PROJECT_TASK_LIMIT),
});
export type Factory = z.infer<typeof factorySchema>;

export const FACTORY_PLUGIN = {
  id: "factory",
  label: "Factory",
  // Off until the whole loop works (KB-ARCH-019); each project's Factory is off as well.
  defaultEnabled: false,
  page: {
    id: "factory",
    initialOrder: 40,
    label: "Factory",
    group: "apps",
    parent: "apps",
    order: 8,
    database: true,
    icon: "app-factory",
  },
  capability: {
    id: "factory",
    label: "Factory",
    purpose:
      "Turn a project's task board into a queue of approved specs. With the Factory on, the board gains the columns Spec, Queued, Building, In review, Deploying and Needs attention. Write spec on a task creates a spec for it and moves the task to Spec; when you approve the last step of that spec, the task moves to Queued.",
    access:
      "Settings → Plugins → Factory to show the page; Sidebar → Apps → Factory; choose the project, then Turn on or Turn off; Sidebar → Projects → a task's More actions → Write spec",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "One Factory per project, off by default, kept in the connected database by project path. It does not build yet: a queued task waits. Turning it on needs room for six columns within the board's limit of 12 and fails when a column already has one of their names. While it is on, these columns cannot be renamed or deleted, and a person cannot move or create a task in them but can move one out. Turning it off keeps them as ordinary columns. Write spec uses the task's name as the spec title and its description as the first intent; a task keeps one spec. Changing an approved spec moves its task back to Spec, and deleting the spec moves the task to the first ordinary column. No agent can turn the Factory on, queue a task or approve a spec step.",
    confirmation: "None.",
    status: "experimental",
  },
} as const satisfies PluginManifest;
