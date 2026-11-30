import { expect, it } from "vitest";
import type {
  GithubConnectionAction,
  GithubConnectionState,
  GithubOverview,
} from "../bridge/index.js";
import {
  createGithubModel,
  type GithubView,
  githubHasToken,
  githubNeedsMemory,
  githubReadOnly,
  initialGithubView,
} from "./github-model.js";

const state = (
  status: GithubConnectionState["status"],
  account: GithubConnectionState["account"] = null,
): GithubConnectionState => ({ status, account, problem: null });
const overview: GithubOverview = {
  state: "ready",
  problem: null,
  repository: { owner: "acme", name: "widgets" },
  pullRequests: [],
  issues: [],
  checkedAt: 5,
};

/** A backend stand-in that keeps real connection state, so the model is driven end to end. */
function backend(initial: GithubConnectionState["status"] = "missing") {
  const calls: unknown[] = [];
  const fail = { connection: "", overview: "" };
  let status = initial;
  const api = {
    github: async (action: GithubConnectionAction) => {
      calls.push(action);
      if (fail.connection) throw new Error(fail.connection);
      if (action.action === "connect") status = action.temporary ? "temporary" : "connected";
      if (action.action === "disconnect") status = initial === "unavailable" ? initial : "missing";
      const stored = status === "connected" || status === "temporary" || status === "environment";
      return state(status, stored ? { login: "octo", name: null } : null);
    },
    githubOverview: async () => {
      calls.push("overview");
      if (fail.overview) throw new Error(fail.overview);
      return overview;
    },
  };
  const views: GithubView[] = [];
  const model = createGithubModel(api, (view) => views.push(view));
  return { api, calls, fail, views, model, last: () => views.at(-1) ?? initialGithubView };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("knows which states hold a token and which need memory consent", () => {
  expect(githubHasToken("loading")).toBe(false);
  expect(githubHasToken("failed")).toBe(false);
  expect(githubHasToken(state("missing"))).toBe(false);
  expect(githubHasToken(state("connected"))).toBe(true);
  expect(githubHasToken(state("temporary"))).toBe(true);
  expect(githubHasToken(state("environment"))).toBe(true);
  expect(githubNeedsMemory(state("environment"))).toBe(false);
  expect(githubReadOnly(state("environment"))).toBe(true);
  for (const other of ["loading", "failed", state("connected"), state("missing")] as const)
    expect(githubReadOnly(other)).toBe(false);
  expect(githubNeedsMemory(state("connected"))).toBe(false);
  expect(githubNeedsMemory(state("missing"))).toBe(false);
  expect(githubNeedsMemory("loading")).toBe(false);
  for (const status of ["locked", "unavailable", "temporary"] as const)
    expect(githubNeedsMemory(state(status))).toBe(true);
});

it("loads the status without reading a repository while no token is stored", async () => {
  const { model, calls, last } = backend();
  await model.load();
  expect(last().connection).toEqual(state("missing"));
  expect(calls).toEqual([{ action: "status" }]);
  await model.refresh();
  expect(calls).toHaveLength(1);
});

it("connects with a trimmed token, reads the repository, then disconnects and clears it", async () => {
  const { model, calls, last } = backend();
  await model.load();
  expect(model.connect("   ")).toBe(false);
  expect(model.connect("  token-text ")).toBe(true);
  await settle();
  expect(calls.slice(1)).toEqual([{ action: "connect", token: "token-text" }, "overview"]);
  expect(last()).toMatchObject({
    connection: { status: "connected", account: { login: "octo" } },
    overview,
    pending: false,
    refreshing: false,
    error: "",
  });
  await model.disconnect();
  expect(last()).toMatchObject({ connection: { status: "missing" }, overview: null });
  expect(calls.at(-1)).toEqual({ action: "disconnect" });
});

it("sends memory consent only when the backend reported no usable keychain", async () => {
  const { model, calls, last } = backend("unavailable");
  await model.load();
  model.connect("token-text");
  await settle();
  expect(calls[1]).toEqual({ action: "connect", token: "token-text", temporary: true });
  expect(last().connection).toMatchObject({ status: "temporary" });
});

it("keeps the connection and shows the backend's message when a change or a read fails", async () => {
  const { model, fail, last, calls } = backend();
  await model.load();
  fail.connection = "GitHub rejected the token. Connect again with a valid token.";
  model.connect("bad");
  await settle();
  expect(last()).toMatchObject({
    connection: { status: "missing" },
    pending: false,
    error: "GitHub rejected the token. Connect again with a valid token.",
  });
  fail.connection = "";
  fail.overview = "Too many pending operations.";
  model.connect("good");
  await settle();
  expect(last()).toMatchObject({
    connection: { status: "connected" },
    overview: null,
    refreshing: false,
    error: "Too many pending operations.",
  });
  // The page stays usable: the next refresh succeeds and clears the error.
  fail.overview = "";
  await model.refresh();
  expect(last()).toMatchObject({ overview, error: "" });
  expect(calls.filter((call) => call === "overview")).toHaveLength(2);
});

it("reads the repository with an environment token but never sends a change the backend refuses", async () => {
  const { model, calls, last } = backend("environment");
  await model.load();
  expect(calls).toEqual([{ action: "status" }, "overview"]);
  expect(last()).toMatchObject({ connection: { status: "environment" }, overview });
  expect(model.connect("typed-anyway")).toBe(true);
  await model.disconnect();
  await settle();
  expect(calls).toEqual([{ action: "status" }, "overview"]);
  expect(last()).toMatchObject({ connection: { status: "environment" }, pending: false });
  // Still live: a refresh reads the repository again.
  await model.refresh();
  expect(calls.at(-1)).toBe("overview");
});

it("never sends a change before the status is known, or two at once", async () => {
  const { model, calls } = backend();
  expect(model.connect("early")).toBe(true);
  await settle();
  expect(calls).toEqual([]);
  await model.load();
  model.connect("one");
  model.connect("two");
  await settle();
  expect(calls.filter((call) => typeof call === "object")).toEqual([
    { action: "status" },
    { action: "connect", token: "one" },
  ]);
});

it("reports a failed status request and an API without GitHub as failed", async () => {
  const broken = backend();
  broken.fail.connection = "offline";
  await broken.model.load();
  expect(broken.last().connection).toBe("failed");
  const views: GithubView[] = [];
  const absent = createGithubModel({}, (view) => views.push(view));
  await absent.load();
  await absent.refresh();
  await absent.disconnect();
  expect(views.at(-1)?.connection).toBe("failed");
});

it("stops publishing after dispose and publishes again after the next load", async () => {
  const { model, views } = backend();
  await model.load();
  const before = views.length;
  model.connect("token-text");
  model.dispose();
  await settle();
  expect(views).toHaveLength(before + 1);
  await model.load();
  expect(views.at(-1)?.connection).toMatchObject({ status: "connected" });
});
