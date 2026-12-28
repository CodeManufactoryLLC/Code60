import { afterEach, describe, expect, it, vi } from "vitest";
import {
  campaignTreeOpener,
  failureMessages,
  itemName,
  menuTargets,
  openItems,
  openMenuItems,
  openWithSubmenu,
  projectTreeOpener,
  runConfirmation,
  type TreeOpener,
} from "./tree-open-model.js";

const labels = (groups: { label: string; disabled?: boolean | undefined }[][]) =>
  groups.map((group) => group.map((item) => (item.disabled ? `(${item.label})` : item.label)));

describe("tree Open menu model", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers Preview last, when it is given", () => {
    const preview = vi.fn();
    const state = { status: "loading" as const };
    for (const openWith of [true, false]) {
      const items = openMenuItems({ openWith }, state, vi.fn(), preview);
      expect(items.at(-1)?.label).toBe("Preview");
      items.at(-1)?.run();
    }
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it("gives the address of an HTML file of either tree, on this computer only", async () => {
    const api = {
      openWithApps: vi.fn(),
      openWith: vi.fn(),
      htmlPreview: vi.fn().mockResolvedValue({ id: "ab" }),
    };
    const target = { projectId: "p", databaseEpoch: 2, root: "/r" };
    const campaign = { projectId: "p", databaseEpoch: 2, id: "c" };
    const openers = () => [
      projectTreeOpener(api, target, true, vi.fn()),
      campaignTreeOpener(api, campaign, true, vi.fn()),
    ];
    vi.stubGlobal("location", { protocol: "http:", hostname: "192.168.1.4", port: "6060" });
    for (const opener of openers()) expect(opener.preview).toBeUndefined();
    vi.stubGlobal("location", { protocol: "http:", hostname: "127.0.0.1", port: "6060" });
    for (const opener of openers())
      expect(await opener.preview?.("a.html")).toBe("http://ab.localhost:6060/a.html");
    expect(api.htmlPreview.mock.calls).toEqual([
      [{ ...target, path: "a.html" }],
      [{ ...campaign, path: "a.html" }],
    ]);
  });

  it("acts on the whole selection only when the clicked row is part of it", () => {
    expect(menuTargets("a", ["a", "b"])).toEqual(["a", "b"]);
    expect(menuTargets("c", ["a", "b"])).toEqual(["c"]);
    expect(menuTargets("a", ["a"])).toEqual(["a"]);
    expect(menuTargets("a", [])).toEqual(["a"]);
    expect(itemName("notes/plan.md")).toBe("plan.md");
    expect(itemName("plan.md")).toBe("plan.md");
  });

  it("offers Open, then Open with where the computer has it", () => {
    const choose = vi.fn();
    const ready = {
      status: "ready" as const,
      apps: {
        apps: [
          { id: "/TextEdit.app", name: "TextEdit" },
          { id: "/Zed.app", name: "Zed" },
        ],
        defaultApp: "/TextEdit.app",
        other: true,
      },
    };
    expect(openMenuItems({ openWith: false }, ready, choose).map((item) => item.label)).toEqual([
      "Open",
    ]);
    const [open, openWith] = openMenuItems({ openWith: true }, ready, choose);
    expect(open?.label).toBe("Open");
    expect(openWith?.label).toBe("Open with");
    expect(labels((openWith?.submenu ?? []).map((group) => [...group]))).toEqual([
      ["TextEdit (default)", "Zed"],
      ["Other…"],
    ]);
    open?.run();
    openWith?.run();
    for (const item of openWith?.submenu?.flat() ?? []) item.run();
    expect(choose.mock.calls).toEqual([
      [{ kind: "default" }],
      [{ kind: "app", id: "/TextEdit.app" }],
      [{ kind: "app", id: "/Zed.app" }],
      [{ kind: "other" }],
    ]);
  });

  it("shows the apps while they load, when none is shared, and when they cannot be listed", () => {
    const choose = vi.fn();
    const loading = openWithSubmenu({ status: "loading" }, choose);
    expect(labels(loading.map((group) => [...group]))).toEqual([["(Finding apps…)"]]);
    loading[0]?.[0]?.run();
    expect(
      labels(
        openWithSubmenu(
          { status: "ready", apps: { apps: [], defaultApp: null, other: true } },
          choose,
        ).map((group) => [...group]),
      ),
    ).toEqual([["Other…"]]);
    const failed = openWithSubmenu(
      { status: "failed", message: "“a” was moved or deleted." },
      choose,
    );
    expect(labels(failed.map((group) => [...group]))).toEqual([["(“a” was moved or deleted.)"]]);
    failed[0]?.[0]?.run();
    expect(choose).not.toHaveBeenCalled();
  });

  it("leaves out Other… where it cannot open the items (folders on Windows)", () => {
    const choose = vi.fn();
    const zed = { id: "C:\\Zed.exe", name: "Zed" };
    const folders = (apps: (typeof zed)[]) =>
      openWithSubmenu(
        { status: "ready", apps: { apps, defaultApp: null, other: false } },
        choose,
      ).map((group) => [...group]);
    expect(labels(folders([zed]))).toEqual([["Zed"]]);
    expect(labels(folders([]))).toEqual([["(No apps for folders)"]]);
    folders([])[0]?.[0]?.run();
    expect(choose).not.toHaveBeenCalled();
  });

  it("writes one toast per item that did not open, naming it and the app", () => {
    const failures = [
      { path: "notes/gone.md", reason: "missing" as const },
      { path: "a.png", reason: "failed" as const },
    ];
    expect(
      failureMessages(
        { cancelled: false, app: "Preview", failures, runnable: [] },
        { kind: "app", id: "/P.app" },
      ),
    ).toEqual(["“gone.md” was moved or deleted.", "Could not open “a.png” in Preview."]);
    expect(
      failureMessages({ cancelled: false, app: null, failures, runnable: [] }, { kind: "default" }),
    ).toEqual(["“gone.md” was moved or deleted.", "Could not open “a.png” in its default app."]);
    expect(
      failureMessages(
        { cancelled: false, app: null, failures, runnable: [] },
        { kind: "other" },
      )[1],
    ).toBe("Could not open “a.png” in the chosen app.");
  });

  it("opens and reports failures without trying again", async () => {
    const fail = vi.fn();
    const open = vi
      .fn<TreeOpener["open"]>()
      .mockResolvedValueOnce({
        cancelled: false,
        app: "Zed",
        failures: [
          { path: "a", reason: "failed" },
          { path: "b", reason: "missing" },
        ],
        runnable: [],
      })
      .mockRejectedValueOnce(new Error("That app can no longer open these items."))
      .mockRejectedValueOnce(undefined);
    const opener: TreeOpener = { openWith: true, apps: vi.fn(), open, fail };
    const ask = vi.fn();
    await openItems(opener, ["a", "b"], { kind: "app", id: "/Zed.app" }, ask);
    await openItems(opener, ["a"], { kind: "app", id: "/Zed.app" }, ask);
    await openItems(opener, ["a"], { kind: "default" }, ask);
    expect(ask).not.toHaveBeenCalled();
    expect(fail.mock.calls).toEqual([
      ["Could not open “a” in Zed."],
      ["“b” was moved or deleted."],
      ["That app can no longer open these items."],
      ["Could not open the selected items."],
    ]);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("asks before items run as programs, and opens them only after a yes", async () => {
    const fail = vi.fn();
    const ran = { cancelled: false, app: null, failures: [], runnable: [] };
    const open = vi
      .fn<TreeOpener["open"]>()
      .mockResolvedValue({ ...ran, runnable: ["tools/run.sh"] });
    const opener: TreeOpener = { openWith: true, apps: vi.fn(), open, fail };
    const no = vi.fn().mockResolvedValue(false);
    await openItems(opener, ["a.txt", "tools/run.sh"], { kind: "default" }, no);
    expect(no).toHaveBeenCalledWith(["tools/run.sh"]);
    expect(open).toHaveBeenCalledTimes(1);
    open.mockResolvedValueOnce({ ...ran, runnable: ["tools/run.sh"] }).mockResolvedValueOnce(ran);
    const yes = vi.fn().mockResolvedValue(true);
    await openItems(opener, ["a.txt", "tools/run.sh"], { kind: "default" }, yes);
    expect(yes).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenLastCalledWith(["a.txt", "tools/run.sh"], { kind: "default" }, true);
    expect(fail).not.toHaveBeenCalled();
    expect(runConfirmation(["tools/run.sh"])).toEqual({
      title: "Run “run.sh”?",
      text: "“run.sh” will run as a program on this computer. Open it only if you trust it.",
    });
    expect(runConfirmation(["a.sh", "b.exe"]).title).toBe("Run 2 programs?");
  });

  it("sends the app already picked in Other… with the confirmed request", async () => {
    const ran = { cancelled: false, app: "Tool", failures: [], runnable: [] };
    const pick = "8e4f6f3c-4d0e-4c8b-9a52-0f6a1d2b3c4d";
    const open = vi
      .fn<TreeOpener["open"]>()
      .mockResolvedValueOnce({ ...ran, app: null, runnable: ["Tool.app"], pick })
      .mockResolvedValueOnce(ran);
    const opener: TreeOpener = { openWith: true, apps: vi.fn(), open, fail: vi.fn() };
    await openItems(opener, ["a.txt"], { kind: "other" }, vi.fn().mockResolvedValue(true));
    expect(open).toHaveBeenLastCalledWith(["a.txt"], { kind: "other", pick }, true);
  });

  it("sends a chat tree's and a campaign's identity with each request", async () => {
    const outcome = { cancelled: false, app: null, failures: [], runnable: [] };
    const apps = { apps: [], defaultApp: null };
    const api = {
      openWithApps: vi.fn().mockResolvedValue(apps),
      openWith: vi.fn().mockResolvedValue(outcome),
      htmlPreview: vi.fn().mockResolvedValue({ id: "ab" }),
    };
    const target = { projectId: "p", databaseEpoch: 2, root: "/r" };
    const fail = vi.fn();
    const project = projectTreeOpener(api, target, true, fail);
    expect(project.openWith).toBe(true);
    expect(project.fail).toBe(fail);
    await project.apps(["a"]);
    await project.open(["a"], { kind: "default" });
    expect(api.openWithApps).toHaveBeenCalledWith({ ...target, paths: ["a"] });
    await project.open(["a"], { kind: "default" }, true);
    expect(api.openWith).toHaveBeenLastCalledWith({
      ...target,
      paths: ["a"],
      choice: { kind: "default" },
      confirmed: true,
    });
    expect(api.openWith).toHaveBeenCalledWith({
      ...target,
      paths: ["a"],
      choice: { kind: "default" },
    });
    const campaign = { projectId: "p", databaseEpoch: 2, id: "c" };
    const opener = campaignTreeOpener(api, campaign, false, fail);
    expect(opener.openWith).toBe(false);
    await opener.apps(["b"]);
    await opener.open(["b"], { kind: "default" }, true);
    expect(api.openWith).toHaveBeenLastCalledWith({
      ...campaign,
      paths: ["b"],
      choice: { kind: "default" },
      confirmed: true,
    });
    await opener.open(["b"], { kind: "other" });
    expect(api.openWithApps).toHaveBeenLastCalledWith({ ...campaign, paths: ["b"] });
    expect(api.openWith).toHaveBeenLastCalledWith({
      ...campaign,
      paths: ["b"],
      choice: { kind: "other" },
    });
  });
});
