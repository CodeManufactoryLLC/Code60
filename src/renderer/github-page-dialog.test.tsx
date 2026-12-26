import { type DependencyList, isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ApplicationClient,
  GithubRepositories,
  GithubWrite,
  GithubWriteRequest,
} from "../bridge/index.js";
import { type GithubView, githubDialogMovedText } from "./github-model.js";
import { type GithubContent, GithubPage } from "./github-page.js";

type Slot = { value?: unknown; dependencies?: DependencyList | undefined };
type Hooks = { slots: Slot[]; index: number; effects: (() => unknown)[] };
const current = vi.hoisted(() => ({ hooks: undefined as Hooks | undefined }));
const next = () => {
  const hooks = current.hooks;
  if (!hooks) throw new Error("Missing hook scope");
  const index = hooks.index++;
  hooks.slots[index] ??= {};
  return { hooks, slot: hooks.slots[index] };
};
const changed = (before: DependencyList | undefined, after: DependencyList | undefined) =>
  !before ||
  !after ||
  before.length !== after.length ||
  after.some((value, index) => !Object.is(value, before[index]));

// GithubPage's own state only: the dialog and lists are covered by github-page.test.tsx.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const { slot } = next();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (update: unknown) => {
        slot.value = typeof update === "function" ? update(slot.value) : update;
      },
    ];
  },
  useMemo: (compute: () => unknown, dependencies: DependencyList) => {
    const { slot } = next();
    if (changed(slot.dependencies, dependencies)) slot.value = compute();
    slot.dependencies = dependencies;
    return slot.value;
  },
  useEffect: (effect: () => unknown, dependencies?: DependencyList) => {
    const { hooks, slot } = next();
    if (changed(slot.dependencies, dependencies)) hooks.effects.push(effect);
    slot.dependencies = dependencies;
  },
}));

beforeEach(() => {
  current.hooks = { slots: [], index: 0, effects: [] };
});
afterEach(() => {
  current.hooks = undefined;
});

const WIDGETS = "11111111-1111-4111-8111-111111111111";
const API = "22222222-2222-4222-8222-222222222222";
const both = (): GithubRepositories => ({
  databaseEpoch: 3,
  repositories: [
    {
      repository: { owner: "acme", name: "api" },
      projects: [{ projectId: API, label: "api" }],
    },
    {
      repository: { owner: "acme", name: "Widgets" },
      projects: [{ projectId: WIDGETS, label: "widgets" }],
    },
  ],
  otherProjects: 0,
  noRemote: [],
});

type Content = Parameters<typeof GithubContent>[0];
/** Renders GithubPage once, running effects whose dependencies changed (polling is paused). */
function render(api: ApplicationClient): Content {
  const hooks = current.hooks;
  if (!hooks) throw new Error("Missing hook scope");
  hooks.index = 0;
  const tree = GithubPage({ api, pollingPaused: true });
  for (const effect of hooks.effects.splice(0)) effect();
  if (!isValidElement(tree)) throw new Error("GithubPage rendered nothing");
  return (tree as ReactElement<Content>).props;
}

it("sends a dialog's change only to the repository shown when it opened, and drops that refusal on close", async () => {
  let repositories = both();
  const writes: GithubWriteRequest[] = [];
  const api = {
    github: async () => ({
      status: "connected",
      account: { login: "octo", name: null },
      problem: null,
    }),
    githubRepositories: async () => structuredClone(repositories),
    githubOverview: async (request?: { projectId: string }) => ({
      state: "ready",
      problem: null,
      repository:
        request?.projectId === WIDGETS
          ? { owner: "acme", name: "Widgets" }
          : { owner: "acme", name: "api" },
      pullRequests: [],
      issues: [],
      checkedAt: 5,
    }),
    githubWrite: async (request: GithubWriteRequest) => {
      writes.push(request);
      return { done: true, problem: null, uncertain: false };
    },
  } as unknown as ApplicationClient;
  let page = render(api);
  await vi.waitFor(() => expect(render(api).view.overview).not.toBeNull());
  page = render(api);
  // Nothing picked: the first repository, acme/api, is shown. A Close dialog opens for it.
  expect(page.view.selected).toBe("acme/api");
  page.onDialog({ kind: "close", target: "issue", number: 12, title: "Stale" });
  page = render(api);
  // acme/api's project is forgotten while the dialog is open: acme/widgets is shown instead.
  repositories = { ...both(), repositories: both().repositories.slice(1) };
  page.onRefresh();
  await vi.waitFor(() =>
    expect(render(api).view).toMatchObject({ selected: "acme/widgets", refreshing: false }),
  );
  page = render(api);
  const close: GithubWrite = { action: "set-state", target: "issue", number: 12, state: "closed" };
  const notice = await page.onDialogWrite?.(close);
  // Nothing reaches acme/widgets#12; the dialog says why.
  expect(writes).toEqual([]);
  expect(notice).toEqual({ kind: "error", text: githubDialogMovedText });
  page = render(api);
  expect(page.view.writeNotice?.text).toBe(githubDialogMovedText);
  // Closing the dialog drops the refusal, so it does not stay above the lists.
  page.onDialog(null);
  page = render(api);
  expect(page.dialog).toBeNull();
  expect((page.view as GithubView).writeNotice).toBeNull();
  // A dialog opened now belongs to acme/widgets, and its change goes there.
  page.onDialog({ kind: "close", target: "issue", number: 12, title: "Stale" });
  page = render(api);
  expect((await page.onDialogWrite?.(close))?.kind).toBe("success");
  expect(writes.map((write) => write.projectId)).toEqual([WIDGETS]);
});
