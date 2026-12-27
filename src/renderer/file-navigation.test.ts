import { describe, expect, it, vi } from "vitest";
import { type FileContext, parseFileContext, type Snapshot } from "../bridge/index.js";
import {
  fileOpenerProject,
  fileOpenerTarget,
  prepareFileNavigation,
  sameFileContext,
  showsProjectFiles,
} from "./file-navigation.js";
import type { ShownSnapshot } from "./shown-view.js";

const scope = { database: "/db", directory: "/project" };
/** A snapshot field with one project loaded as the runtime `id`, which the database did not save. */
const open = (id: string, path: string): Partial<Snapshot> => ({
  knownProjects: [
    {
      id,
      instanceId: id,
      unsaved: true,
      path,
      openedAt: "",
      loaded: { active: false, chatIds: [], workerIds: [] },
    },
  ],
});
const snapshot = () =>
  ({ database: scope.database, ...open("instance-a", "/project"), worktrees: null }) as Snapshot;
describe("project-root file navigation", () => {
  it("matches validated file snapshots independently of object property order", () => {
    const context: FileContext = {
      project: "/project",
      projectId: "03c57371-50ca-4072-83f0-5d8892d5addf",
      databaseEpoch: 2,
      root: "/project",
      directories: [""],
      preview: "source.ts",
    };
    const validated = parseFileContext(context);
    expect(JSON.stringify(validated)).not.toBe(JSON.stringify(context));
    expect(sameFileContext(validated, context)).toBe(true);
    for (const change of [
      { projectId: "1c201ec4-45fc-4a59-8182-6e5ed25906aa" },
      { databaseEpoch: 3 },
      { project: "/other" },
      { root: "/other" },
      { preview: "other.ts" },
      { directories: ["", "src"] },
      { active: false },
    ])
      expect(sameFileContext({ ...context, ...change }, context)).toBe(false);
    expect(sameFileContext(null, context)).toBe(false);
    expect(sameFileContext(context, undefined)).toBe(false);
  });
  it("uses the worker owner, never ambient project selection, for file-panel availability", () => {
    const state = {
      chat: { kind: "relay" },
      runs: [
        { record: { id: "project-worker" } },
        { record: { id: "relay-worker" }, relay: { targetId: "elsewhere" } },
      ],
    } as unknown as ShownSnapshot;
    expect(showsProjectFiles(undefined, undefined)).toBe(false);
    expect(showsProjectFiles(state, undefined)).toBe(false);
    expect(showsProjectFiles(state, "relay-worker")).toBe(false);
    expect(showsProjectFiles(state, "missing")).toBe(false);
    expect(showsProjectFiles(state, "project-worker")).toBe(true);
    expect(
      showsProjectFiles({ ...state, chat: { ...state.chat, kind: "project" } }, undefined),
    ).toBe(true);
  });
  it("shows a campaign assistant its campaign's project files, like its Work Owner", () => {
    const campaign = "6f1d1a4e-6a0b-4d55-9b1e-6d5b8c3f0a11";
    const state = {
      chat: { kind: "relay", customAgentId: "helper", directory: "/private/helper" },
      chats: [],
      customAgents: [
        { id: "helper", name: "Helper", campaign },
        { id: "writer", name: "Writer" },
      ],
      runs: [{ record: { id: "relay-worker" }, relay: { targetId: "elsewhere" } }],
    } as unknown as ShownSnapshot;
    expect(showsProjectFiles(state, undefined)).toBe(true);
    // Its workers keep their own files, as Relay's do.
    expect(showsProjectFiles(state, "relay-worker")).toBe(false);
    // Until the assistants are known, it already takes the project file view, not Relay's, so its
    // private folder never shows; that view stays empty until its campaign's project is shown.
    const { customAgents: _, ...pending } = state;
    expect(showsProjectFiles(pending as ShownSnapshot, undefined)).toBe(true);
    // A Custom Assistant of no campaign keeps Relay's own files.
    expect(
      showsProjectFiles({ ...state, chat: { ...state.chat, customAgentId: "writer" } }, undefined),
    ).toBe(false);
  });
  it("offers Open and Open with in a campaign assistant's File Explorer, as in its Work Owner's", () => {
    const campaign = "6f1d1a4e-6a0b-4d55-9b1e-6d5b8c3f0a11";
    const owner = { kind: "project", projectId: "shop", campaign: { id: campaign } };
    const state = {
      chat: owner,
      chats: [owner],
      customAgents: [
        { id: "helper", name: "Helper", campaign },
        { id: "writer", name: "Writer" },
      ],
      projectId: "shop",
    } as unknown as ShownSnapshot;
    const assistant = { kind: "relay", customAgentId: "helper", directory: "/private/helper" };
    const shown = (chat: object, projectId: string | null = "shop") =>
      ({ ...state, chat, projectId }) as unknown as ShownSnapshot;
    expect(fileOpenerProject(state)).toBe("shop");
    expect(fileOpenerProject(shown(assistant))).toBe("shop");
    // Never another project's root, nor Relay's or another assistant's private folder.
    expect(fileOpenerProject(shown(assistant, "other"))).toBeNull();
    expect(fileOpenerProject(shown(assistant, null))).toBeNull();
    expect(fileOpenerProject(shown({ kind: "relay" }))).toBeNull();
    expect(fileOpenerProject(shown({ kind: "relay", customAgentId: "writer" }))).toBeNull();
    expect(fileOpenerProject(undefined)).toBeNull();
  });
  it("acts in a campaign assistant's tree only while its root is the shown project's folder", () => {
    const campaign = "6f1d1a4e-6a0b-4d55-9b1e-6d5b8c3f0a11";
    const owner = { kind: "project", projectId: "shop", campaign: { id: campaign } };
    const assistant = { kind: "relay", customAgentId: "helper", directory: "/private/helper" };
    const state = (chat: object, directory: string | null = "/repos/shop") =>
      ({
        chat,
        chats: [owner],
        customAgents: [{ id: "helper", name: "Helper", campaign }],
        projectId: "shop",
        directory,
      }) as unknown as ShownSnapshot;
    expect(fileOpenerTarget(state(assistant), "/repos/shop")).toEqual({
      projectId: "shop",
      root: "/repos/shop",
    });
    // A tree still drawn from another folder, the assistant's private one included, never acts.
    expect(fileOpenerTarget(state(assistant), "/private/helper")).toBeNull();
    expect(fileOpenerTarget(state(assistant), "/repos/other")).toBeNull();
    expect(fileOpenerTarget(state(assistant, null), "/repos/shop")).toBeNull();
    expect(fileOpenerTarget(state(assistant), null)).toBeNull();
    // A project chat's tree acts in its root, as before; the backend checks that root.
    expect(fileOpenerTarget(state(owner), "/repos/shop")).toEqual({
      projectId: "shop",
      root: "/repos/shop",
    });
    expect(fileOpenerTarget(state({ kind: "relay" }), "/repos/shop")).toBeNull();
    expect(fileOpenerTarget(undefined, "/repos/shop")).toBeNull();
  });
  it("ignores legacy worktree roots without polling inventory", async () => {
    const latest = snapshot();
    const api = { poll: vi.fn(async () => {}), snapshot: vi.fn(async () => latest) };
    expect(await prepareFileNavigation(api, scope, "/worker")).toBe(latest);
    expect(api.poll).not.toHaveBeenCalled();
  });
  it("discards late navigation across project and database changes", async () => {
    for (const changed of [open("instance-a", "/other"), { database: "/other-db" }]) {
      const api = { poll: vi.fn(), snapshot: vi.fn(async () => ({ ...snapshot(), ...changed })) };
      expect(await prepareFileNavigation(api, scope, "/private-chat")).toBeNull();
    }
  });
  it("requires a project and propagates snapshot failures", async () => {
    const api = {
      poll: vi.fn(),
      snapshot: vi.fn(async (): Promise<Snapshot> => {
        throw Error("Unavailable");
      }),
    };
    await expect(prepareFileNavigation(api, { ...scope, directory: null })).rejects.toThrow(
      "Open a project",
    );
    await expect(prepareFileNavigation(api, scope)).rejects.toThrow("Unavailable");
  });
  it("rejects a reopened project instance or database even when their paths are unchanged", async () => {
    const captured = { ...scope, projectId: "instance-a", databaseEpoch: 2 };
    // The project is told apart by its open instance, not by which project the backend selected.
    for (const changed of [open("instance-b", "/project"), { databaseEpoch: 3 }]) {
      const api = {
        snapshot: vi.fn(async () => ({ ...snapshot(), databaseEpoch: 2, ...changed })),
      };
      expect(await prepareFileNavigation(api, captured)).toBeNull();
    }
    const latest = { ...snapshot(), databaseEpoch: 2 };
    expect(await prepareFileNavigation({ snapshot: async () => latest }, captured)).toBe(latest);
  });
});
