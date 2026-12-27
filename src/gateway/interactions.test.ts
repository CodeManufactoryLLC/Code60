import { afterEach, expect, it, vi } from "vitest";
import { GATEWAY_LIMITS, type Interaction } from "../bridge/index.js";
import { Interactions } from "./interactions.js";

afterEach(() => vi.useRealTimers());

it("binds a single-use decision to its active page and revokes later async requests", async () => {
  const emit = vi.fn<(owner: string, value: Interaction) => void>();
  const ended = vi.fn();
  const interactions = new Interactions([], emit, ended);
  expect(await interactions.run("absent", () => interactions.confirm("clear-logs", "Detail"))).toBe(
    false,
  );
  interactions.attach("page");
  const pending = interactions.run("page", () => interactions.confirm("clear-logs", "Detail"));
  expect(emit.mock.calls[0]?.[1]).toMatchObject({
    kind: "confirm",
    presentation: "clear-logs",
    title: "Clear logs?",
  });
  const id = emit.mock.calls[0]?.[1].id as string;
  await expect(interactions.answer("other", { id, accepted: true })).rejects.toThrow("expired");
  await interactions.answer("page", { id, accepted: true });
  expect(await pending).toBe(true);
  expect(ended).toHaveBeenCalledWith("page", id);
  await expect(interactions.answer("page", { id, accepted: true })).rejects.toThrow("expired");
  const detached = interactions.run("page", () => interactions.pick("folder"));
  expect(interactions.list("page")).toHaveLength(1);
  expect(interactions.list("other")).toHaveLength(0);
  interactions.detach("page");
  expect(await detached).toBeNull();
  expect(await interactions.run("page", () => interactions.confirm("clear-logs", "Detail"))).toBe(
    false,
  );
});

it("hands confirmations to the session taking control while choosers stay with their page", async () => {
  const emit = vi.fn<(owner: string, value: Interaction) => void>();
  const ended = vi.fn();
  const interactions = new Interactions([], emit, ended);
  interactions.attach("a:1:page");
  const confirmation = interactions.run("a:1:page", () =>
    interactions.confirm("clear-logs", "Detail"),
  );
  const chooser = interactions.run("a:1:page", () => interactions.pick("folder"));
  const [confirmId, chooserId] = interactions.list("a:1:page").map((entry) => entry.id);
  // Takeover by session b: the confirmation waits for b's page; the chooser ends with a's page.
  interactions.handOff("a", "b");
  interactions.detach("a:1:page");
  expect(await chooser).toBeNull();
  expect(ended).toHaveBeenCalledWith("a:1:page", confirmId);
  expect(ended).toHaveBeenCalledWith("a:1:page", chooserId);
  await expect(
    interactions.answer("a:1:page", { id: confirmId as string, accepted: true }),
  ).rejects.toThrow("expired");
  // Control moves again before b's page attaches, so c's page receives it instead.
  interactions.handOff("b", "c");
  interactions.attach("b:2:page");
  expect(interactions.list("b:2:page")).toEqual([]);
  interactions.attach("c:3:page");
  expect(interactions.list("c:3:page").map((entry) => entry.id)).toEqual([confirmId]);
  await interactions.answer("c:3:page", { id: confirmId as string, accepted: true });
  expect(await confirmation).toBe(true);
  expect(ended).toHaveBeenLastCalledWith("c:3:page", confirmId);
  // A decision whose heir is revoked before attaching ends cancelled.
  const orphan = interactions.run("c:3:page", () => interactions.confirm("clear-logs", "Again"));
  interactions.handOff("c", "d");
  interactions.revokeHandOffs("d");
  expect(await orphan).toBe(false);
  expect(interactions.list("c:3:page")).toEqual([]);
});

it("rejects a chooser answer when its page detaches while the choice resolves", async () => {
  const { mkdir, mkdtemp, realpath, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-int-race-")));
  await mkdir(join(dir, "repo"));
  try {
    const ended = vi.fn();
    const interactions = new Interactions([dir], () => {}, ended, {
      env: { HOME: "/nonexistent-home" },
    });
    interactions.attach("page");
    const pending = interactions.run("page", () => interactions.pick("folder"));
    const id = interactions.list("page")[0]?.id as string;
    const listing = await interactions.choices("page", { id });
    const answering = interactions.answer("page", {
      id,
      accepted: true,
      choice: listing.entries.find((entry) => entry.name === "repo")?.id,
    });
    interactions.detach("page");
    await expect(answering).rejects.toThrow("expired");
    expect(await pending).toBeNull();
    expect(ended).toHaveBeenCalledTimes(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("titles repository pickers so callers can tell them from project folders", async () => {
  const interactions = new Interactions([], () => {});
  interactions.attach("page");
  const pending = interactions.run("page", () => interactions.pick("repository"));
  expect(interactions.list("page")[0]).toMatchObject({
    kind: "pick",
    picker: "repository",
    title: "Choose repository",
  });
  interactions.detach("page");
  expect(await pending).toBeNull();
});

it("expires unanswered decisions and dismisses the browser dialog", async () => {
  vi.useFakeTimers();
  const ended = vi.fn();
  const interactions = new Interactions([], () => {}, ended);
  interactions.attach("page");
  const pending = interactions.run("page", () => interactions.confirm("clear-logs", "Detail"));
  const id = interactions.list("page")[0]?.id as string;
  await vi.advanceTimersByTimeAsync(GATEWAY_LIMITS.interactionMs);
  expect(await pending).toBe(false);
  expect(ended).toHaveBeenCalledWith("page", id);
  expect(interactions.list("page")).toEqual([]);
  await expect(interactions.choices("page", { id })).rejects.toThrow("expired");
});

it("tells a refusal from no answer at all", async () => {
  vi.useFakeTimers();
  const interactions = new Interactions(
    [],
    () => {},
    () => {},
  );
  // No page to show it: nobody answered.
  expect(
    await interactions.run("absent", () => interactions.confirmOutcome("clear-logs", "Detail")),
  ).toBe("unanswered");
  interactions.attach("page");
  const ask = () => interactions.run("page", () => interactions.confirmOutcome("clear-logs", "D"));
  const next = () => interactions.list("page")[0]?.id as string;
  const declined = ask();
  await interactions.answer("page", { id: next(), accepted: false });
  expect(await declined).toBe("declined");
  const accepted = ask();
  await interactions.answer("page", { id: next(), accepted: true });
  expect(await accepted).toBe("accepted");
  // Time ran out: still no answer, never a refusal.
  const expired = ask();
  await vi.advanceTimersByTimeAsync(GATEWAY_LIMITS.interactionMs);
  expect(await expired).toBe("unanswered");
  // The page left before answering.
  const left = ask();
  interactions.detach("page");
  expect(await left).toBe("unanswered");
});

it("captures authenticated page ownership across awaits and rejects detached or absent owners", async () => {
  const interactions = new Interactions([], () => {});
  expect(() => interactions.page()).toThrow("detached");
  expect(() => interactions.run("absent", () => interactions.page())).toThrow("detached");
  interactions.attach("first");
  interactions.attach("second");
  await Promise.all(
    ["first", "second"].map((owner) =>
      interactions.run(owner, async () => {
        await Promise.resolve();
        expect(interactions.page()).toBe(owner);
      }),
    ),
  );
  interactions.detach("first");
  expect(() => interactions.run("first", () => interactions.page())).toThrow("detached");
  expect(interactions.run("second", () => interactions.page())).toBe("second");
  interactions.close();
  expect(() => interactions.run("second", () => interactions.page())).toThrow("detached");
});

it("derives private setup ownership from active asynchronous page context and revokes detached pages", async () => {
  const interactions = new Interactions([], () => {});
  expect(() => interactions.currentOwner()).toThrow("no longer active");
  expect(() => interactions.run("unattached", () => interactions.currentOwner())).toThrow(
    "no longer active",
  );
  interactions.attach("page-a");
  interactions.attach("page-b");
  const owners = await Promise.all(
    ["page-a", "page-b"].map((owner) =>
      interactions.run(owner, async () => {
        await Promise.resolve();
        return interactions.currentOwner();
      }),
    ),
  );
  expect(owners).toEqual(["page-a", "page-b"]);
  interactions.run("page-a", () => {
    interactions.detach("page-a");
    expect(() => interactions.currentOwner()).toThrow("no longer active");
  });
  expect(interactions.run("page-b", () => interactions.currentOwner())).toBe("page-b");
  interactions.close();
  expect(() => interactions.run("page-b", () => interactions.currentOwner())).toThrow(
    "no longer active",
  );
});

it("refreshes chooser timeout on activity while still enforcing idle expiry, max cap, and detach revocation", async () => {
  const { mkdir, mkdtemp, realpath, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-int-timer-")));
  await mkdir(join(dir, "repo"));
  try {
    vi.useFakeTimers();
    const ended = vi.fn();
    const interactions = new Interactions([dir], () => {}, ended, {
      env: { HOME: "/nonexistent-home" },
    });
    interactions.attach("page");
    const pending = interactions.run("page", () => interactions.pickFolder());
    const id = interactions.list("page")[0]?.id as string;

    // Advance 90s (< 120s), then browse: timer must reset so another 90s does NOT expire.
    await vi.advanceTimersByTimeAsync(90_000);
    const first = await interactions.choices("page", { id });
    expect(first.directory).toBe(dir);
    await vi.advanceTimersByTimeAsync(90_000);
    const second = await interactions.choices("page", { id });
    expect(second.directory).toBe(dir);
    expect(ended).not.toHaveBeenCalled();

    // Going idle for a full interactionMs still expires the chooser cleanly.
    await vi.advanceTimersByTimeAsync(GATEWAY_LIMITS.interactionMs);
    expect(await pending).toBeNull();
    expect(ended).toHaveBeenCalledWith("page", id);
    await expect(interactions.choices("page", { id })).rejects.toThrow("expired");
  } finally {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  }
});

it("supports live setRoots, remembered parent folder, disableAutoApprove, and restricted warning enforcement", async () => {
  const { mkdir, mkdtemp, realpath, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-int-roots-")));
  const firstRoot = join(root, "first");
  const secondRoot = join(root, "second");
  await mkdir(join(firstRoot, "team", "proj-1"), { recursive: true });
  await mkdir(join(firstRoot, "team", "proj-2"), { recursive: true });
  await mkdir(join(secondRoot, "srv-app"), { recursive: true });
  try {
    const interactions = new Interactions(
      [firstRoot],
      () => {},
      () => {},
      {
        env: { HOME: "/nonexistent-home" },
        autoApproveEnabled: () => true,
      },
    );
    interactions.attach("page");
    interactions.rememberFolderParent(join(firstRoot, "team", "proj-1"));

    // Picker starts directly in remembered parent directory (team).
    const pick1 = interactions.run("page", () => interactions.pickFolder());
    const id1 = interactions.list("page")[0]?.id as string;
    const listing1 = await interactions.choices("page", { id: id1 });
    expect(listing1.directory).toBe(join(firstRoot, "team"));
    expect(listing1.autoApproveEnabled).toBe(true);
    const proj2 = listing1.entries.find((e) => e.name === "proj-2");
    await interactions.answer("page", {
      id: id1,
      accepted: true,
      choice: proj2?.id,
      disableAutoApprove: true,
    });
    expect(await pick1).toEqual({
      path: join(firstRoot, "team", "proj-2"),
      disableAutoApprove: true,
      acknowledgeWarning: false,
    });

    // Live root expansion makes secondRoot immediately visible to future pickers.
    interactions.setRoots([firstRoot, secondRoot]);
    expect(interactions.currentRoots()).toEqual([firstRoot, secondRoot]);
    const pick2 = interactions.run("page", () => interactions.pickFolder());
    const id2 = interactions.list("page")[0]?.id as string;
    const rootsView = await interactions.choices("page", { id: id2, rootsView: true });
    expect(rootsView.roots?.map((r) => r.path)).toEqual([firstRoot, secondRoot]);
    interactions.detach("page");
    expect(await pick2).toBeNull();

    // Database pickers open directly in the default Code60 databases directory when inside roots.
    const dbDir = join(firstRoot, "data", "code60", "databases");
    await mkdir(dbDir, { recursive: true });
    const dbInteractions = new Interactions(
      [firstRoot],
      () => {},
      () => {},
      {
        env: { HOME: firstRoot, XDG_DATA_HOME: join(firstRoot, "data") },
      },
    );
    dbInteractions.attach("page");
    const dbPick = dbInteractions.run("page", () => dbInteractions.pick("database-open"));
    const dbId = dbInteractions.list("page")[0]?.id as string;
    const dbChoices = await dbInteractions.choices("page", { id: dbId });
    expect(dbChoices.directory).toBe(dbDir);
    dbInteractions.detach("page");
    expect(await dbPick).toBeNull();

    // Enriched confirmProject enforces acknowledgeWarning when restricted.level === "warn".
    interactions.attach("page");
    const confirmTask = interactions.run("page", () =>
      interactions.confirmProject("/Users/test/.ssh", {
        path: "/Users/test/.ssh",
        gitStatus: "not_repository",
        hasMcpConfig: false,
        autoApproveEnabled: true,
        restricted: { level: "warn", reason: "Contains SSH keys." },
      }),
    );
    const confirmId = interactions.list("page")[0]?.id as string;
    await expect(interactions.answer("page", { id: confirmId, accepted: true })).rejects.toThrow(
      "Explicit confirmation",
    );
    await interactions.answer("page", {
      id: confirmId,
      accepted: true,
      acknowledgeWarning: true,
      disableAutoApprove: true,
    });
    expect(await confirmTask).toEqual({
      accepted: true,
      disableAutoApprove: true,
      acknowledgeWarning: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
