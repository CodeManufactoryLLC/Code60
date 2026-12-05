import type { PluginManifest } from "./plugin.js";

/** OpenSpec: browse a project's `openspec/` changes and specs (KB-ARCH-015). */
export const OPENSPEC_PLUGIN = {
  id: "openspec",
  label: "OpenSpec",
  defaultEnabled: true,
  page: {
    id: "openspec",
    initialOrder: 38,
    label: "OpenSpec",
    group: "apps",
    parent: "apps",
    order: 6,
    database: true,
    icon: "app-openspec",
  },
  capability: {
    id: "openspec",
    label: "OpenSpec",
    purpose:
      "Browse a project's OpenSpec folder: active changes with task progress, each change's proposal, design, tasks and spec deltas, the main specs with their requirements and scenarios, and archived changes.",
    access:
      "Sidebar → Apps → OpenSpec; choose Changes, Specs or Archive; select a change or spec for its details; Refresh",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "Reads the openspec folder of an open or recent project, the same projects Projects lists; a worktree opened as a project shows that worktree's copy. Read-only: files are never changed. Symbolic links are not followed. Files over 256 KB are skipped and each list stops at 500 entries. Markdown is shown without raw HTML or remote images, and links open only after browser confirmation. The view does not watch files; use Refresh after editing them. No agent or MCP access.",
    confirmation: "Existing permissions apply.",
    status: "shipped",
  },
} as const satisfies PluginManifest;
