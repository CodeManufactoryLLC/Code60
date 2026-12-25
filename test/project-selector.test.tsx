import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { Modal } from "../src/renderer/modal.js";
import {
  matchingProjects,
  readProjectFacts,
  selectorProjects,
} from "../src/renderer/project-selector.js";
import { ProjectSelector, ProjectSelectorDialog } from "../src/renderer/project-selector-dialog.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const web = { id: "web", path: "/code/web-shop", openedAt: "2026-12-25T11:26:00.000Z" };
const api = { id: "api", path: "/code/api", openedAt: "2026-12-22T12:00:00.000Z" };
const text = (node: unknown): string =>
  Array.isArray(node)
    ? node.map(text).join("")
    : typeof node === "string" || typeof node === "number"
      ? String(node)
      : node && typeof node === "object"
        ? text((node as Node).props?.children)
        : "";

afterEach(() => {
  harness().unmount();
});

function setup(input: Partial<Parameters<typeof ProjectSelector>[0]> = {}) {
  const props = {
    projects: [web, api],
    facts: {
      github: new Map([["web", { owner: "acme", name: "shop" }]]),
      noRemote: new Set(["api"]),
      campaigns: new Map([["web", 3]]),
    },
    action: "Open" as const,
    busy: false,
    error: "",
    now: NOW,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onForget: vi.fn(),
    onClose: vi.fn(),
    ...input,
  };
  const tree = () => {
    const root = elements(harness().render(() => ProjectSelector(props)));
    const footer = root.find((node) => node.type === Modal)?.props.footer;
    return [...root, ...elements(footer)];
  };
  const one = (found: (node: Node) => boolean) => {
    const node = tree().find(found);
    if (!node) throw new Error("No such element");
    return node.props;
  };
  return {
    props,
    rows: () => tree().filter((node) => node.type === "li"),
    checked: () =>
      tree().find((node) => node.props.type === "radio" && node.props.checked)?.props.value,
    choose: (id: string) =>
      (
        one((node) => node.props.type === "radio" && node.props.value === id).onChange as () => void
      )(),
    search: (value: string) =>
      (
        one((node) => node.props.labelText === "Search projects").onChange as (
          event: unknown,
        ) => void
      )({ target: { value } }),
    submit: () =>
      (one((node) => node.type === "form").onSubmit as (event: unknown) => void)({
        preventDefault: () => {},
      }),
    main: () => one((node) => node.props.type === "submit"),
    label: (name: string) => one((node) => node.props["aria-label"] === name),
    text: () =>
      tree()
        .map((node) => (node.type === "p" ? text(node) : ""))
        .join(""),
  };
}

describe("the Project Selector", () => {
  it("shows each project's name, age, folder, GitHub origin and campaigns", () => {
    const rows = setup().rows().map(text);
    expect(rows[0]).toBe("web-shop 34m ago /code/web-shop (GitHub) 3 campaigns");
    expect(rows[1]).toBe("api 3d ago /code/api (no remote) 0 campaigns");
    harness().unmount();
    // Nothing is claimed about a project before its facts are read.
    expect(setup({ facts: {} }).rows().map(text)[0]).toBe("web-shop 34m ago /code/web-shop ");
  });

  it("links a project to its GitHub repository, and to nothing without a remote", () => {
    const links = setup()
      .rows()
      .map((row) => elements(row).find((node) => node.type === "a")?.props);
    expect(links).toEqual([
      expect.objectContaining({
        href: "https://github.com/acme/shop",
        target: "_blank",
        rel: "noopener noreferrer",
      }),
      undefined,
    ]);
  });

  it("gives each path's full text on hover, as a long one loses its start", () => {
    const paths = setup()
      .rows()
      .flatMap((row) => elements(row))
      .filter((node) => node.props.className === "project-selector-path");
    expect(paths.map((node) => [node.props["data-tooltip"], text(node)])).toEqual([
      ["/code/web-shop", "/code/web-shop"],
      ["/code/api", "/code/api"],
    ]);
  });

  it("opens the selected project, or the first match of a search", () => {
    const selector = setup({ selected: "api" });
    expect(selector.checked()).toBe("api");
    selector.submit();
    expect(selector.props.onSelect).toHaveBeenLastCalledWith(api);
    selector.choose("web");
    selector.submit();
    expect(selector.props.onSelect).toHaveBeenLastCalledWith(web);
    selector.search("API");
    expect(selector.rows()).toHaveLength(1);
    selector.submit();
    expect(selector.props.onSelect).toHaveBeenLastCalledWith(api);
  });

  it("has nothing to open without a match or a project", () => {
    const selector = setup();
    selector.search("nothing");
    expect(selector.main().disabled).toBe(true);
    expect(selector.text()).toBe("No matching projects");
    selector.submit();
    expect(selector.props.onSelect).not.toHaveBeenCalled();
    harness().unmount();
    expect(setup({ projects: [] }).text()).toBe("No projects yet");
  });

  it("forgets one project by name, and waits while busy", () => {
    const selector = setup();
    (selector.label("Forget api").onClick as () => void)();
    expect(selector.props.onForget).toHaveBeenCalledExactlyOnceWith(api);
    harness().unmount();
    const busy = setup({ busy: true });
    expect(busy.label("Forget api").disabled).toBe(true);
    expect(busy.main().disabled).toBe(true);
    busy.submit();
    expect(busy.props.onSelect).not.toHaveBeenCalled();
  });
});

describe("a request for the Project Selector", () => {
  const dialog = (request: Parameters<typeof ProjectSelectorDialog>[0]["request"]) => {
    const connection = {
      openProjectFolder: vi.fn((onOpened?: () => void) => onOpened?.()),
      openRecentProject: vi.fn((_path: string, onOpened?: () => void) => onOpened?.()),
      addProject: vi.fn((onAdded: (id: string) => void) => onAdded("added")),
      removeRecentProject: vi.fn(),
    };
    const onClose = vi.fn();
    const tree = harness().render(() =>
      ProjectSelectorDialog({
        api: { pluginCall: vi.fn(async () => []) } as unknown as ApplicationClient,
        snapshot: { databaseEpoch: 1, knownProjects: [api, web] } as unknown as Snapshot,
        request,
        connection,
        busy: false,
        error: "",
        onClose,
      }),
    ) as unknown as { props: Parameters<typeof ProjectSelector>[0] };
    return { connection, onClose, props: tree.props };
  };

  it("opens the project in Chats when no field asked for it", () => {
    const { connection, onClose, props } = dialog({});
    expect(props.action).toBe("Open");
    expect(props.projects.map(({ id }) => id)).toEqual(["web", "api"]);
    props.onSelect(api);
    expect(connection.openRecentProject).toHaveBeenCalledWith("/code/api", onClose);
    props.onNew();
    expect(connection.openProjectFolder).toHaveBeenCalledWith(onClose);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("gives a field the chosen or added project, opening nothing", () => {
    const onChoose = vi.fn();
    const { connection, onClose, props } = dialog({ selected: "api", onChoose });
    expect(props).toMatchObject({ action: "Select", selected: "api" });
    props.onSelect(web);
    props.onNew();
    expect(onChoose.mock.calls).toEqual([["web"], ["added"]]);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(connection.openRecentProject).not.toHaveBeenCalled();
    expect(connection.openProjectFolder).not.toHaveBeenCalled();
  });
});

describe("the selector's data", () => {
  it("lists projects most recently opened first, without changing the snapshot", () => {
    const known = [api, web];
    expect(selectorProjects({ knownProjects: known }).map(({ id }) => id)).toEqual(["web", "api"]);
    expect(known).toEqual([api, web]);
  });

  it("matches every word of the query anywhere in the path", () => {
    expect(matchingProjects([web, api], " shop CODE ")).toEqual([web]);
    expect(matchingProjects([web, api], "")).toEqual([web, api]);
  });

  it("names each project's repository, and the projects that have no remote", async () => {
    const repository = { owner: "acme", name: "shop" };
    const client = {
      githubRepositories: vi.fn(async () => ({
        databaseEpoch: 1,
        repositories: [{ repository, projects: [{ projectId: "web", label: "web-shop" }] }],
        otherProjects: 2,
        noRemote: ["api"],
      })),
      pluginCall: vi.fn(async () => []),
    } as unknown as ApplicationClient;
    expect(await readProjectFacts(client, 1)).toEqual({
      github: new Map([["web", repository]]),
      noRemote: new Set(["api"]),
      campaigns: new Map(),
    });
  });

  it("counts campaigns that are not archived, and leaves out what it cannot read", async () => {
    const client = {
      githubRepositories: vi.fn(async () => {
        throw new Error("offline");
      }),
      pluginCall: vi.fn(async () => [
        { projectId: "web", archived: false },
        { projectId: "web", archived: true },
      ]),
    } as unknown as ApplicationClient;
    expect(await readProjectFacts(client, 1)).toEqual({ campaigns: new Map([["web", 1]]) });
  });
});
