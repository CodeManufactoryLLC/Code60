import type { PluginManifest } from "./plugin.js";

/** OpenSpec: browse a project's `openspec/` changes and specs. */
export const OPENSPEC_PLUGIN = {
  id: "openspec",
  label: "OpenSpec",
  defaultEnabled: true,
  switchable: true,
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
      "Browse a project's OpenSpec folder: active changes with task progress, each change's proposal, design, tasks and spec deltas, the main specs with their requirements and scenarios, and archived changes. Validate, archive and create changes with your own openspec command.",
    access:
      "Sidebar → Apps → OpenSpec; Project shows every project's folder or one; choose Changes, Specs or Archive; select a change or spec for its details; New change (asks for the project when every project is shown); a change's Validate or Archive; More actions → Refresh or Validate all (one project)",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "Reads the openspec folder of any project the database knows, the same projects Projects lists; a worktree opened as a project shows that worktree's copy. With every project shown, it reads four folders at a time, lists each project's items under its name and leaves out projects without a folder. Browsing never changes files. Symbolic links are not followed. Files over 256 KB are skipped and each list stops at 500 entries. Markdown is shown without raw HTML or remote images, and links open only after browser confirmation. The view does not watch files; use Refresh after editing them. Validate, Archive and New change run the openspec command found on PATH in the project folder (tested with 1.14.2; Code60 never installs it), one at a time, for up to 60 seconds each, with telemetry turned off; without it they stay disabled with install instructions. Archive moves the change to changes/archive and applies its spec changes to the main specs. No agent or MCP access.",
    confirmation: "Archiving a change requires browser confirmation.",
    status: "shipped",
  },
} as const satisfies PluginManifest;
