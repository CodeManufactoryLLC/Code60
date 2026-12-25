import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ArchivedItem, ArchiveList } from "../bridge/index.js";
import {
  ALL_PROJECTS,
  bothText,
  emptyText,
  needsCampaign,
  projectChoices,
  projectName,
  shownItems,
} from "./archive-model.js";
import { openRestored } from "./archive-open.js";
import {
  ArchiveView,
  type ArchiveViewProps,
  archiveActions,
  STALE_ARCHIVE,
} from "./archive-page.js";

const shop = { id: "11111111-1111-4111-8111-111111111111", path: "/work/shop" };
const web = { id: "22222222-2222-4222-8222-222222222222", path: "/work/web" };
const item = (over: Partial<ArchivedItem>): ArchivedItem => ({
  kind: "chat",
  id: "chat-1",
  name: "Fix login",
  project: shop,
  archivedAt: "2026-12-24T10:00:00.000Z",
  folderMissing: false,
  ...over,
});
const items = [
  item({}),
  item({ id: "c1", kind: "campaign", name: "Orders export", project: web }),
  item({
    id: "chat-2",
    name: "Work Owner",
    project: web,
    campaign: { id: "c1", name: "Orders export", archived: true },
  }),
  item({ id: "a1", kind: "assistant", name: "Login helper", project: null, archivedAt: null }),
];

describe("the archive model", () => {
  it("offers each project of the listed items, by name", () => {
    expect(projectChoices(items)).toEqual([
      { id: shop.id, name: "shop" },
      { id: web.id, name: "web" },
    ]);
  });

  it("keeps a chosen project's items and those of no project (REQ-005)", () => {
    expect(shownItems(items, shop.id, "").map((entry) => entry.name)).toEqual([
      "Fix login",
      "Login helper",
    ]);
    expect(shownItems(items, ALL_PROJECTS, "")).toHaveLength(4);
  });

  it("searches names, ignoring letter case, together with the project filter (REQ-014)", () => {
    expect(shownItems(items, ALL_PROJECTS, "  LOGIN ").map((entry) => entry.name)).toEqual([
      "Fix login",
      "Login helper",
    ]);
    expect(shownItems(items, web.id, "login").map((entry) => entry.name)).toEqual(["Login helper"]);
    // Only the name is searched, not the project or the campaign.
    expect(shownItems(items, ALL_PROJECTS, "web")).toEqual([]);
  });

  it("asks to restore both only for an item of an archived campaign (REQ-017)", () => {
    expect(items.map(needsCampaign)).toEqual([false, false, true, false]);
    expect(needsCampaign(item({ campaign: { id: "c2", name: "Open one", archived: false } }))).toBe(
      false,
    );
    expect(bothText(items[2] as ArchivedItem)).toBe(
      "Work Owner belongs to the archived campaign Orders export. Restore both?",
    );
  });

  it("names the project, and says why the list is empty", () => {
    expect(projectName(items[3] as ArchivedItem)).toBe("None");
    expect(emptyText(0)).toBe("Nothing is archived.");
    expect(emptyText(3)).toBe("No archived items match.");
  });
});

/** Every element of a tree, depth first, including those in props such as a modal's footer. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  const nested = Object.values(element.props).flatMap((value) =>
    isValidElement(value) || Array.isArray(value) ? elements(value as ReactNode) : [],
  );
  return [element, ...nested];
}

function view(over: Partial<ArchiveViewProps> = {}) {
  const props: ArchiveViewProps = {
    id: "ar",
    list: { items, problems: [] } satisfies ArchiveList,
    error: "",
    loading: false,
    busy: false,
    lastCheckedAt: null,
    project: ALL_PROJECTS,
    query: "",
    confirm: undefined,
    left: undefined,
    onProject: vi.fn(),
    onQuery: vi.fn(),
    onRefresh: vi.fn(),
    onRestore: vi.fn(),
    onDelete: vi.fn(),
    onCancel: vi.fn(),
    ...over,
  };
  return {
    props,
    tree: ArchiveView(props),
    html: renderToStaticMarkup(<ArchiveView {...props} />),
  };
}
/** Calls one of an element's handlers, failing when the element or handler is missing. */
function fire(
  element: ReactElement<Record<string, unknown>> | undefined,
  name: string,
  ...args: unknown[]
) {
  const handler = element?.props[name];
  if (typeof handler !== "function") throw new Error(`No ${name}`);
  return (handler as (...values: unknown[]) => unknown)(...args);
}
const byText = (tree: ReactNode, text: string) =>
  elements(tree).filter((element) => element.props.itemText === text);

describe("the archive page", () => {
  it("lists every kind with its project, campaign and archive time (REQ-001, REQ-004)", () => {
    const { html } = view();
    for (const name of ["Fix login", "Orders export", "Work Owner", "Login helper"])
      expect(html).toContain(name);
    for (const kind of ["Chat", "Campaign", "Custom assistant"]) expect(html).toContain(kind);
    expect(html).toContain("Campaign: Orders export");
    expect(html).toContain(">shop<");
    expect(html).toContain("None");
    expect(html).toContain("Unknown");
    expect(html).toContain("All projects");
  });

  it("offers Restore and Delete on each item, and Restore never for a missing folder (REQ-009, REQ-020)", () => {
    const missing = item({ name: "Lost", folderMissing: true });
    const { tree, html, props } = view({
      list: { items: [items[0] as ArchivedItem, missing], problems: [] },
    });
    expect(html).toContain("Project folder is missing");
    const restore = byText(tree, "Restore");
    expect(restore.map((element) => element.props.disabled)).toEqual([false, true]);
    expect(byText(tree, "Delete")).toHaveLength(2);
    fire(restore[0], "onClick");
    expect(props.onRestore).toHaveBeenCalledWith(items[0], false);
    fire(byText(tree, "Delete")[1], "onClick");
    expect(props.onDelete).toHaveBeenCalledWith(missing);
  });

  it("filters and searches as the person asks", () => {
    const filtered = view({ project: shop.id });
    expect(filtered.html).toContain("Fix login");
    expect(filtered.html).not.toContain("Orders export");
    const searched = view({ query: "owner" });
    expect(searched.html).toContain("Work Owner");
    expect(searched.html).not.toContain("Fix login");
    expect(view({ query: "nothing like it" }).html).toContain("No archived items match.");
    expect(view({ list: { items: [], problems: [] } }).html).toContain("Nothing is archived.");
    // A project with no archived items left falls back to all of them.
    expect(view({ project: "33333333-3333-4333-8333-333333333333" }).html).toContain("Fix login");
  });

  it("asks nothing itself before a delete: the backend's own dialog confirms it (REQ-010)", () => {
    const { tree } = view();
    expect(elements(tree).some((element) => String(element.props.title).startsWith("Delete"))).toBe(
      false,
    );
  });

  it("asks before restoring both, and restores both only on Restore both (REQ-017, REQ-019)", () => {
    const target = items[2] as ArchivedItem;
    const { tree, props, html } = view({ confirm: { type: "both", item: target } });
    expect(html).toContain("Restore Orders export too?");
    const modal = elements(tree).find(
      (element) => element.props.title === "Restore Orders export too?",
    );
    const [cancel, both] = elements(modal?.props.footer as ReactNode).filter(
      (element) => typeof element.props.onClick === "function",
    );
    fire(cancel, "onClick");
    expect(props.onRestore).not.toHaveBeenCalled();
    fire(both, "onClick");
    expect(props.onRestore).toHaveBeenCalledWith(target, true);
  });

  it("says what a delete left behind and what could not be read", () => {
    const { html } = view({
      left: { name: "Fix login", lines: ["Worker abc in shop: still running"] },
      list: { items, problems: ["Some saved chats of web could not be read."] },
      error: "Could not load the archive.",
    });
    expect(html).toContain("Could not remove everything of Fix login.");
    expect(html).toContain("Worker abc in shop: still running");
    expect(html).toContain("Some saved chats of web could not be read.");
  });

  it("passes the filter, search and refresh to the page", () => {
    const { tree, props } = view();
    const select = elements(tree).find((element) => element.props.labelText === "Project");
    fire(select, "onChange", { target: { value: web.id } });
    expect(props.onProject).toHaveBeenCalledWith(web.id);
    const search = elements(tree).find((element) => element.props.placeholder === "Search by name");
    fire(search, "onChange", { target: { value: "x" } });
    fire(search, "onClear");
    expect(vi.mocked(props.onQuery).mock.calls).toEqual([["x"], [""]]);
    const refresh = elements(tree).find((element) => typeof element.props.onRefresh === "function");
    fire(refresh, "onRefresh");
    expect(props.onRefresh).toHaveBeenCalled();
  });
});

describe("restoring and deleting from the page", () => {
  function setup() {
    const api = {
      archiveRestore: vi.fn(async () => ({
        name: "Fix login",
        open: { kind: "conversation" as const, projectId: shop.id, id: "chat-1" },
      })),
      archiveDelete: vi.fn(async () => ({ deleted: true, notRemoved: [] as string[] })),
    };
    const notify = vi.fn();
    const onOpen = vi.fn();
    const reload = vi.fn(async () => {});
    return {
      api,
      notify,
      onOpen,
      reload,
      actions: archiveActions({ api, databaseEpoch: 4, listEpoch: 4, notify, onOpen, reload }),
    };
  }

  it("restores, reads the list again and shows a toast naming it with Open (REQ-006 to REQ-008)", async () => {
    const { api, notify, onOpen, reload, actions } = setup();
    await actions.restore(items[0] as ArchivedItem, false);
    expect(api.archiveRestore).toHaveBeenCalledWith({
      kind: "chat",
      id: "chat-1",
      projectId: shop.id,
      databaseEpoch: 4,
      withCampaign: false,
    });
    expect(reload).toHaveBeenCalled();
    const [text, tone, action] = notify.mock.calls[0] as [
      string,
      string,
      { label: string; run(): void },
    ];
    expect([text, tone, action.label]).toEqual(["Restored Fix login.", "success", "Open"]);
    action.run();
    expect(onOpen).toHaveBeenCalledWith(
      { kind: "conversation", projectId: shop.id, id: "chat-1" },
      shop.path,
    );
  });

  it("deletes, reads the list again and returns what was left (REQ-011)", async () => {
    const { api, notify, reload, actions } = setup();
    expect(await actions.remove(items[3] as ArchivedItem)).toEqual([]);
    expect(api.archiveDelete).toHaveBeenCalledWith({
      kind: "assistant",
      id: "a1",
      projectId: null,
      databaseEpoch: 4,
    });
    expect(reload).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("Deleted Login helper.", "success");
    api.archiveDelete.mockResolvedValueOnce({ deleted: true, notRemoved: ["left"] });
    expect(await actions.remove(items[3] as ArchivedItem)).toEqual(["left"]);
    expect(notify).toHaveBeenLastCalledWith("Deleted Login helper, but not everything.", "warning");
    // Cancelled in the backend's dialog: nothing changed, so no toast and no new read (REQ-012).
    reload.mockClear();
    notify.mockClear();
    api.archiveDelete.mockResolvedValueOnce({ deleted: false, notRemoved: [] });
    expect(await actions.remove(items[3] as ArchivedItem)).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("refuses a list read under another database, sending nothing and reading it again", async () => {
    const api = { archiveRestore: vi.fn(), archiveDelete: vi.fn() };
    const reload = vi.fn(async () => {});
    const actions = archiveActions({
      api,
      databaseEpoch: 5,
      listEpoch: 4,
      notify: vi.fn(),
      onOpen: vi.fn(),
      reload,
    });
    await expect(actions.restore(items[0] as ArchivedItem, false)).rejects.toThrow(STALE_ARCHIVE);
    await expect(actions.remove(items[0] as ArchivedItem)).rejects.toThrow(STALE_ARCHIVE);
    expect(() => actions.current()).toThrow(STALE_ARCHIVE);
    expect(api.archiveRestore).not.toHaveBeenCalled();
    expect(api.archiveDelete).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("says so when the backend has no archive", async () => {
    const actions = archiveActions({
      api: {},
      databaseEpoch: undefined,
      listEpoch: undefined,
      notify: vi.fn(),
      onOpen: vi.fn(),
      reload: async () => {},
    });
    await expect(actions.restore(items[0] as ArchivedItem, false)).rejects.toThrow(
      "Could not restore",
    );
    await expect(actions.remove(items[0] as ArchivedItem)).rejects.toThrow("Could not delete");
  });
});

describe("Open in the restore toast", () => {
  function ports(loaded: boolean, shown: boolean) {
    return {
      snapshot: () =>
        ({
          databaseEpoch: 2,
          knownProjects: loaded
            ? [
                {
                  id: shop.id,
                  path: shop.path,
                  openedAt: "",
                  instanceId: "inst-1",
                  loaded: { active: true, chatIds: [], workerIds: [] },
                },
              ]
            : [{ id: shop.id, path: shop.path, openedAt: "" }],
          chats: shown
            ? [
                {
                  kind: "project",
                  projectId: "inst-1",
                  archived: false,
                  run: { id: "chat-1", pending: [] },
                },
              ]
            : [],
        }) as never,
      openProject: vi.fn(async () => "inst-2"),
      open: vi.fn(async () => true),
      chatAction: vi.fn(async () => true),
      waitFor: vi.fn(),
    };
  }

  it("opens a chat of a loaded project at once (REQ-008)", async () => {
    const p = ports(true, true);
    await openRestored({ kind: "conversation", projectId: shop.id, id: "chat-1" }, shop.path, p);
    expect(p.openProject).not.toHaveBeenCalled();
    expect(p.open).toHaveBeenCalledWith({ kind: "conversation", id: "chat-1" });
  });

  it("loads a project first, then waits for its chat to show", async () => {
    const p = ports(false, false);
    await openRestored({ kind: "conversation", projectId: shop.id, id: "chat-1" }, shop.path, p);
    expect(p.openProject).toHaveBeenCalledWith(shop.path, 2);
    expect(p.waitFor).toHaveBeenCalledWith("chat-1");
  });

  it("opens a campaign's Work Owner and an assistant", async () => {
    const p = ports(true, false);
    await openRestored({ kind: "campaign", projectId: shop.id, campaignId: "c1" }, shop.path, p);
    expect(p.chatAction).toHaveBeenCalledWith({
      type: "new",
      projectId: "inst-1",
      campaign: { id: "c1" },
    });
    await openRestored({ kind: "custom-agent", id: "a1" }, undefined, p);
    expect(p.open).toHaveBeenCalledWith({ kind: "custom-agent", id: "a1" });
    await expect(
      openRestored({ kind: "conversation", projectId: shop.id, id: "x" }, undefined, p),
    ).rejects.toThrow("Its project is unknown.");
  });
});
