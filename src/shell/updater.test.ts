import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { USER_ERROR_TEXT_BYTES } from "../platform/index.js";
import {
  AUTOMATIC_CHECK_DELAY_MS,
  AUTOMATIC_CHECK_INTERVAL_MS,
  AutomaticUpdateChecks,
  feedFile,
  manifestName,
  newerVersion,
  offerMatches,
  parseUpdatePolicy,
  prerelease,
  type UpdateOffer,
  type UpdatePolicy,
  type UpdatePorts,
  Updater,
  type UpdateState,
  updateMenuLabel,
  updateRequested,
  updateSupport,
  verifyManifest,
} from "./updater.js";

const sha = (letter: string) => `${letter.repeat(86)}==`;
const github = { provider: "github", owner: "CodeManufactoryLLC", repo: "Code60" } as const;

function keys() {
  const pair = generateKeyPairSync("ed25519");
  return {
    metadataKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    signed(value: unknown) {
      const body = Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
      return { body, signature: sign(null, body, pair.privateKey).toString("base64") };
    },
  };
}

describe("update policy", () => {
  it("reads the feed, publisher and metadata key a package was built with", () => {
    expect(
      parseUpdatePolicy(
        JSON.stringify({
          feed: github,
          metadataKey: "",
          releaseSigned: true,
        }),
      ),
    ).toEqual({ feed: github, metadataKey: null, releaseSigned: true });
    expect(
      parseUpdatePolicy(
        JSON.stringify({ feed: { provider: "generic", url: "http://127.0.0.1:4000/feed/" } }),
      ),
    ).toEqual({
      feed: { provider: "generic", url: "http://127.0.0.1:4000/feed" },
      metadataKey: null,
      releaseSigned: false,
    });
  });

  it.each([
    "not json",
    "null",
    "{}",
    JSON.stringify({ feed: { provider: "github", owner: "a/b", repo: "c" } }),
    JSON.stringify({ feed: { provider: "github", owner: "a" } }),
    JSON.stringify({ feed: { provider: "generic", url: "http://example.com/feed" } }),
    JSON.stringify({ feed: { provider: "generic", url: "http://localhost:4000/feed" } }),
    JSON.stringify({ feed: { provider: "generic", url: "https://user:secret@example.com/" } }),
    JSON.stringify({ feed: { provider: "generic", url: "https://example.com/?to=elsewhere" } }),
    JSON.stringify({ feed: { provider: "generic", url: "file:///tmp/feed" } }),
    JSON.stringify({ feed: { provider: "s3", bucket: "x" } }),
  ])("refuses a malformed or unsafe policy: %s", (text) => {
    expect(parseUpdatePolicy(text)).toBeNull();
  });

  it("names release files on the feed", () => {
    expect(manifestName("linux", "x64")).toBe("update-linux-x64.json");
    expect(feedFile(github, "update-linux-x64.json")).toBe(
      "https://github.com/CodeManufactoryLLC/Code60/releases/latest/download/update-linux-x64.json",
    );
    expect(feedFile({ provider: "generic", url: "http://127.0.0.1:1/f" }, "a.sig")).toBe(
      "http://127.0.0.1:1/f/a.sig",
    );
  });
});

describe("update support (SEC-4.4.6)", () => {
  const policy: UpdatePolicy = {
    feed: github,
    metadataKey: "key",
    releaseSigned: true,
  };
  const base = { packaged: true, appImage: true, publisher: "Example", policy };

  it("updates only a packaged build that can verify what it downloads", () => {
    for (const os of ["darwin", "linux"])
      expect(updateSupport({ ...base, os })).toEqual({ supported: true });
    // Windows: the update must come from whoever signed the running program.
    expect(updateSupport({ ...base, os: "win32" })).toEqual({
      supported: true,
      publisher: "Example",
    });
    expect(updateSupport({ ...base, os: "linux" })).not.toHaveProperty("publisher");
  });

  it.each([
    ["source checkout", { os: "linux", packaged: false }, "from source"],
    ["no policy", { os: "linux", policy: null }, "without an update source"],
    ["unsigned program", { os: "win32", publisher: null }, "unsigned"],
    ["ad-hoc signature", { os: "darwin", policy: { ...policy, releaseSigned: false } }, "unsigned"],
    ["deb install", { os: "linux", appImage: false }, "newer package"],
    ["no metadata key", { os: "linux", policy: { ...policy, metadataKey: null } }, "unsigned"],
  ])("refuses with a reason: %s", (_name, patch, reason) => {
    const support = updateSupport({ ...base, ...patch });
    expect(support.supported).toBe(false);
    expect(support).toMatchObject({ reason: expect.stringContaining(reason) });
  });
});

describe("versions (SEC-4.4.7)", () => {
  it("accepts only a strictly later release", () => {
    expect(newerVersion("1.2.3", "1.2.4")).toBe(true);
    expect(newerVersion("1.9.9", "2.0.0")).toBe(true);
    expect(newerVersion("1.2.10", "1.2.9")).toBe(false);
    for (const offered of ["1.2.3", "1.2.2", "0.9.9", "v1.2.4", "1.2", "", "x", "1.2.4+build"])
      expect(newerVersion("1.2.3", offered), offered).toBe(false);
    expect(newerVersion("development", "9.9.9")).toBe(false);
  });

  it("orders prereleases by semantic-version precedence and keeps release builds off them", () => {
    // A release build never moves to a prerelease.
    expect(newerVersion("1.2.3", "1.2.4-beta.1")).toBe(false);
    expect(newerVersion("1.2.3", "2.0.0-alpha.1")).toBe(false);
    // A prerelease build moves to a later prerelease or to a release.
    for (const [current, offered] of [
      ["1.0.0-alpha.3", "1.0.0-alpha.4"],
      ["1.0.0-alpha.3", "1.0.0-alpha.10"],
      ["1.0.0-alpha.3", "1.0.0-beta.1"],
      ["1.0.0-alpha", "1.0.0-alpha.1"],
      ["1.0.0-alpha.3", "1.0.0"],
      ["1.0.0-alpha.3", "1.0.1-alpha.1"],
      ["0.0.1-alpha.0", "1.0.0-alpha.3"],
      ["1.0.0-1", "1.0.0-alpha"],
    ] as [string, string][]) {
      expect(newerVersion(current, offered), `${current} to ${offered}`).toBe(true);
      expect(newerVersion(offered, current), `${offered} to ${current}`).toBe(false);
    }
    expect(newerVersion("1.0.0-alpha.3", "1.0.0-alpha.3")).toBe(false);
    expect(prerelease("1.0.0-alpha.3")).toBe(true);
    expect(prerelease("1.0.0")).toBe(false);
    expect(prerelease("not a version")).toBe(false);
  });
});

describe("signed release metadata (SEC-4.4.5)", () => {
  const offer: UpdateOffer = {
    version: "1.2.4",
    files: [{ name: "Code60-1.2.4-linux-x86_64.AppImage", sha512: sha("a") }],
  };

  it("trusts metadata signed by the key the package was built with", () => {
    const k = keys();
    const { body, signature } = k.signed(offer);
    expect(verifyManifest(body, signature, k.metadataKey)).toEqual(offer);
    expect(verifyManifest(body, `${signature}\n`, k.metadataKey)).toEqual(offer);
  });

  it("refuses altered metadata, another key, and a malformed signature or key", () => {
    const k = keys();
    const { body, signature } = k.signed(offer);
    const altered = Buffer.from(body.toString().replace("1.2.4", "1.2.5"));
    expect(verifyManifest(altered, signature, k.metadataKey)).toBeNull();
    expect(verifyManifest(body, signature, keys().metadataKey)).toBeNull();
    expect(verifyManifest(body, "", k.metadataKey)).toBeNull();
    expect(verifyManifest(body, "not a signature", k.metadataKey)).toBeNull();
    expect(verifyManifest(body, signature, "not a key")).toBeNull();
    expect(verifyManifest(body, signature, "")).toBeNull();
  });

  it.each([
    "not json",
    { version: "1.2", files: offer.files },
    { version: "1.2.4", files: [] },
    { version: "1.2.4" },
    { version: "1.2.4", files: [{ name: "../escape", sha512: sha("a") }] },
    { version: "1.2.4", files: [{ name: "ok.AppImage", sha512: "short" }] },
    { version: "1.2.4", files: [null] },
  ])("refuses correctly signed metadata that is malformed: %j", (value) => {
    const k = keys();
    const { body, signature } = k.signed(value);
    expect(verifyManifest(body, signature, k.metadataKey)).toBeNull();
  });

  it("matches an offer only when version, names and checksums are those that were signed", () => {
    expect(offerMatches(offer, offer)).toBe(true);
    expect(offerMatches(offer, { ...offer, version: "1.2.5" })).toBe(false);
    expect(offerMatches(offer, { ...offer, files: [] })).toBe(false);
    for (const file of [
      { name: "Code60-1.2.4-linux-x86_64.AppImage", sha512: sha("b") },
      { name: "other.AppImage", sha512: sha("a") },
    ])
      expect(offerMatches(offer, { ...offer, files: [file] })).toBe(false);
  });
});

describe("update requests (SEC-4.4.4)", () => {
  const offer: UpdateOffer = {
    version: "1.2.4",
    files: [{ name: "a.AppImage", sha512: sha("a") }],
  };

  function fixture(
    options: {
      offer?: UpdateOffer | null;
      policy?: UpdatePolicy;
      manifest?: UpdatePorts["manifest"];
      answers?: boolean[];
      supported?: boolean;
      publisher?: string;
      signers?: (string | null)[];
    } = {},
  ) {
    const answers = [...(options.answers ?? [])];
    const signers = [...(options.signers ?? [])];
    const ports = {
      check: vi.fn(async () => (options.offer === undefined ? offer : options.offer)),
      manifest: vi.fn(
        options.manifest ??
          (async () => {
            throw new Error("no metadata");
          }),
      ),
      download: vi.fn(async (): Promise<readonly string[]> => ["C:\\cache\\Setup.exe"]),
      publisher: vi.fn(async () => signers.shift() ?? null),
      discard: vi.fn(async () => {}),
      install: vi.fn(),
      confirm: vi.fn(async () => answers.shift() ?? false),
      tell: vi.fn(async () => {}),
      announce: vi.fn(),
    } satisfies UpdatePorts;
    const states: UpdateState[] = [];
    const updater = new Updater({
      support:
        options.supported === false
          ? { supported: false, reason: "This is an unsigned build." }
          : { supported: true, ...(options.publisher ? { publisher: options.publisher } : {}) },
      policy: options.policy ?? {
        feed: github,
        metadataKey: null,
        releaseSigned: false,
      },
      currentVersion: "1.2.3",
      ports,
      onChange: (state) => states.push(state),
    });
    return { ports, updater, states };
  }

  it("does nothing until asked", () => {
    const f = fixture();
    expect(f.updater.state).toEqual({ kind: "idle" });
    for (const port of Object.values(f.ports)) expect(port).not.toHaveBeenCalled();
  });

  it("asks before the download and again before the install", async () => {
    const f = fixture({ answers: [true, true] });
    await f.updater.request("ask");
    expect(f.ports.confirm.mock.calls).toEqual([
      ["download", "1.2.4"],
      ["install", "1.2.4"],
    ]);
    expect(f.ports.download).toHaveBeenCalledOnce();
    expect(f.ports.install).toHaveBeenCalledOnce();
    expect(f.states.map((state) => state.kind)).toEqual([
      "checking",
      "available",
      "downloading",
      "ready",
    ]);
  });

  it("downloads nothing when the user declines, and installs nothing when they decline later", async () => {
    const declined = fixture({ answers: [false] });
    expect(await declined.updater.request("ask")).toEqual({ kind: "available", version: "1.2.4" });
    expect(declined.ports.download).not.toHaveBeenCalled();

    const later = fixture({ answers: [true, false, true] });
    expect(await later.updater.request("ask")).toEqual({ kind: "ready", version: "1.2.4" });
    expect(later.ports.install).not.toHaveBeenCalled();
    // The next request installs what is already downloaded, after asking again.
    await later.updater.request("ask");
    expect(later.ports.check).toHaveBeenCalledOnce();
    expect(later.ports.download).toHaveBeenCalledOnce();
    expect(later.ports.install).toHaveBeenCalledOnce();
  });

  it("treats the command-line switch as consent and shows no dialog", async () => {
    const f = fixture();
    await f.updater.request("given");
    expect(f.ports.confirm).not.toHaveBeenCalled();
    expect(f.ports.tell).not.toHaveBeenCalled();
    expect(f.ports.install).toHaveBeenCalledOnce();
    expect(updateRequested(["Code60", "--update"])).toBe(true);
    expect(updateRequested(["--update"])).toBe(false);
    expect(updateRequested(["Code60", "--quit"])).toBe(false);
  });

  it.each([null, { ...offer, version: "1.2.3" }, { ...offer, version: "1.0.0" }])(
    "installs nothing when the feed offers nothing newer: %j",
    async (offered) => {
      const f = fixture({ offer: offered });
      expect(await f.updater.request("ask")).toEqual({ kind: "current" });
      expect(f.ports.download).not.toHaveBeenCalled();
      expect(f.ports.tell).toHaveBeenCalledWith("Code60 is up to date", "You have version 1.2.3.");
    },
  );

  it("downloads only what signed metadata describes when the package has a metadata key", async () => {
    const k = keys();
    const policy = {
      feed: github,
      metadataKey: k.metadataKey,
      releaseSigned: false,
    };
    const good = fixture({ policy, manifest: async () => k.signed(offer) });
    await good.updater.request("given");
    expect(good.ports.install).toHaveBeenCalledOnce();

    for (const manifest of [
      async () => k.signed({ ...offer, files: [{ name: "a.AppImage", sha512: sha("b") }] }),
      async () => keys().signed(offer),
      async () => ({ ...k.signed(offer), signature: "" }),
      async () => {
        throw new Error("PRIVATE_NETWORK_TEXT");
      },
    ]) {
      const bad = fixture({ policy, manifest });
      const state = await bad.updater.request("ask");
      expect(state).toEqual({
        kind: "failed",
        reason: "The update could not be verified, so it was not installed.",
      });
      expect(bad.ports.confirm).not.toHaveBeenCalled();
      expect(bad.ports.download).not.toHaveBeenCalled();
      // The state, which the tray and the command line show, stays fixed (SEC-4.4.8).
      expect(JSON.stringify(bad.states)).not.toContain("PRIVATE");
    }
  });

  it("tells the person what the update source said, redacted and bounded, and nothing else (SEC-4.4.8)", async () => {
    const token = ["ghp", "Ab9x".repeat(10)].join("_");
    const unreachable = fixture();
    unreachable.ports.check.mockRejectedValueOnce(
      new Error(
        `HttpError: 404 "method: GET url: https://user:${token}@github.example/releases" ${"x".repeat(5000)}`,
      ),
    );
    expect(await unreachable.updater.request("ask")).toEqual({
      kind: "failed",
      reason: "Code60 could not reach the update source.",
    });
    const [title, detail] = unreachable.ports.tell.mock.calls[0] as unknown as [string, string];
    expect(title).toBe("No update was installed");
    expect(detail).toMatch(
      /^Code60 could not reach the update source\.\n\nDetails: HttpError: 404/,
    );
    expect(detail).not.toContain(token);
    const said = detail.slice(detail.indexOf("Details: ") + "Details: ".length);
    expect(Buffer.byteLength(said)).toBeLessThanOrEqual(USER_ERROR_TEXT_BYTES);
    // Nothing but the fixed reason is in the state the shell logs and shows in the tray.
    expect(JSON.stringify(unreachable.states)).not.toContain("HttpError");

    // The command-line request shows no dialog, so the update source's words go nowhere.
    const given = fixture();
    given.ports.check.mockRejectedValueOnce(new Error("PRIVATE_FEED_TEXT"));
    await given.updater.request("given");
    expect(given.ports.tell).not.toHaveBeenCalled();
    expect(JSON.stringify(given.states)).not.toContain("PRIVATE");

    // The publisher check's own refusal has nothing of the update source's to show.
    const refused = fixture({
      publisher: "Example LLC",
      signers: ["Someone Else"],
      answers: [true],
    });
    await refused.updater.request("ask");
    expect(refused.ports.tell).toHaveBeenCalledWith(
      "No update was installed",
      "The update could not be downloaded or verified, so it was not installed.",
    );
  });

  it("installs nothing when the check or the verified download fails, with a fixed state", async () => {
    const unreachable = fixture();
    unreachable.ports.check.mockRejectedValueOnce(new Error("PRIVATE_FEED_TEXT"));
    expect(await unreachable.updater.request("ask")).toMatchObject({ kind: "failed" });
    const rejected = fixture({ answers: [true, true] });
    rejected.ports.download.mockRejectedValueOnce(new Error("PRIVATE_SIGNATURE_TEXT"));
    expect(await rejected.updater.request("ask")).toMatchObject({ kind: "failed" });
    for (const f of [unreachable, rejected]) {
      expect(f.ports.install).not.toHaveBeenCalled();
      expect(JSON.stringify(f.states)).not.toContain("PRIVATE");
      // Only the dialog the person asked for shows the update source's words (SEC-4.4.8).
      expect(JSON.stringify(f.ports.tell.mock.calls)).toContain("Details: PRIVATE_");
    }
  });

  it("never checks, downloads or installs in a build that cannot verify an update", async () => {
    const f = fixture({ supported: false });
    expect(f.updater.state).toEqual({ kind: "unsupported", reason: "This is an unsigned build." });
    await f.updater.request("ask");
    await f.updater.request("given");
    expect(f.ports.tell).toHaveBeenCalledOnce();
    for (const port of [f.ports.check, f.ports.manifest, f.ports.download, f.ports.install])
      expect(port).not.toHaveBeenCalled();
  });

  it("installs a Windows package only when the running program's publisher signed it (SEC-4.4.5)", async () => {
    const genuine = fixture({ publisher: "Example LLC", signers: ["Example LLC"] });
    await genuine.updater.request("given");
    expect(genuine.ports.publisher).toHaveBeenCalledWith("C:\\cache\\Setup.exe");
    expect(genuine.ports.discard).not.toHaveBeenCalled();
    expect(genuine.ports.install).toHaveBeenCalledOnce();

    // Unsigned or untrusted (no publisher), another publisher, and a near miss are all refused.
    for (const signer of [null, "Someone Else", "Example LLC ", "example llc"]) {
      const refused = fixture({
        publisher: "Example LLC",
        signers: [signer],
        answers: [true, true],
      });
      expect(await refused.updater.request("ask")).toEqual({
        kind: "failed",
        reason: "The update could not be downloaded or verified, so it was not installed.",
      });
      expect(refused.ports.discard).toHaveBeenCalledWith(["C:\\cache\\Setup.exe"]);
      expect(refused.ports.install).not.toHaveBeenCalled();
    }

    // A download that produced no file has nothing to vouch for it.
    const empty = fixture({ publisher: "Example LLC" });
    empty.ports.download.mockResolvedValueOnce([]);
    expect(await empty.updater.request("given")).toMatchObject({ kind: "failed" });
    expect(empty.ports.install).not.toHaveBeenCalled();

    // Where no publisher is required, no signature is asked for.
    const other = fixture();
    await other.updater.request("given");
    expect(other.ports.publisher).not.toHaveBeenCalled();
  });

  it("runs one request at a time", async () => {
    const f = fixture();
    const [first, second] = await Promise.all([
      f.updater.request("given"),
      f.updater.request("given"),
    ]);
    expect(f.ports.check).toHaveBeenCalledOnce();
    expect(first.kind).toBe("ready");
    expect(second.kind).toBe("checking");
  });

  it("an automatic check reads metadata only and announces each newer version once", async () => {
    const f = fixture({ answers: [true, true] });
    expect(await f.updater.request("background")).toEqual({ kind: "available", version: "1.2.4" });
    expect(f.ports.check).toHaveBeenCalledOnce();
    expect(f.ports.announce).toHaveBeenCalledExactlyOnceWith("1.2.4");
    // No dialog, no download, no install: those wait for the menu entry and its confirmations.
    for (const port of [f.ports.confirm, f.ports.tell, f.ports.download, f.ports.install])
      expect(port).not.toHaveBeenCalled();
    // The next day's check finds the same release and stays quiet.
    await f.updater.request("background");
    expect(f.ports.check).toHaveBeenCalledTimes(2);
    expect(f.ports.announce).toHaveBeenCalledOnce();
    // The menu entry then leads into the confirmed download and the confirmed install.
    await f.updater.request("ask");
    expect(f.ports.confirm.mock.calls).toEqual([
      ["download", "1.2.4"],
      ["install", "1.2.4"],
    ]);
    expect(f.ports.install).toHaveBeenCalledOnce();
  });

  it("an automatic check stays silent when nothing is newer or the check fails", async () => {
    const current = fixture({ offer: null });
    expect(await current.updater.request("background")).toEqual({ kind: "current" });
    const unreachable = fixture();
    unreachable.ports.check.mockRejectedValueOnce(new Error("PRIVATE_FEED_TEXT"));
    expect(await unreachable.updater.request("background")).toEqual({
      kind: "failed",
      reason: "Code60 could not reach the update source.",
    });
    const k = keys();
    const policy = { feed: github, metadataKey: k.metadataKey, releaseSigned: false };
    const forged = fixture({ policy, manifest: async () => keys().signed(offer) });
    expect(await forged.updater.request("background")).toMatchObject({ kind: "failed" });
    for (const f of [current, unreachable, forged]) {
      for (const port of [f.ports.tell, f.ports.confirm, f.ports.announce, f.ports.download])
        expect(port).not.toHaveBeenCalled();
      expect(JSON.stringify(f.states)).not.toContain("PRIVATE");
    }
  });

  it("an automatic check never checks in a build that cannot verify, nor after a download", async () => {
    const unsupported = fixture({ supported: false });
    await unsupported.updater.request("background");
    for (const port of Object.values(unsupported.ports)) expect(port).not.toHaveBeenCalled();

    const ready = fixture({ answers: [true, false] });
    await ready.updater.request("ask");
    expect(await ready.updater.request("background")).toEqual({ kind: "ready", version: "1.2.4" });
    expect(ready.ports.check).toHaveBeenCalledOnce();
    expect(ready.ports.install).not.toHaveBeenCalled();
  });

  it("does not announce a version the user was already offered from the menu", async () => {
    const f = fixture({ answers: [false] });
    await f.updater.request("ask");
    await f.updater.request("background");
    expect(f.ports.announce).not.toHaveBeenCalled();
  });

  it("labels the menu entry for each state", () => {
    expect(updateMenuLabel({ kind: "idle" })).toEqual({
      label: "Check for updates…",
      enabled: true,
    });
    expect(updateMenuLabel({ kind: "checking" }).enabled).toBe(false);
    expect(updateMenuLabel({ kind: "downloading", version: "1.2.4" }).enabled).toBe(false);
    expect(updateMenuLabel({ kind: "available", version: "1.2.4" }).label).toContain("1.2.4");
    expect(updateMenuLabel({ kind: "ready", version: "1.2.4" }).label).toContain("Restart");
    expect(updateMenuLabel({ kind: "unsupported", reason: "x" }).enabled).toBe(true);
  });
});

describe("automatic update checks (SEC-4.4.4)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function schedule(check: () => Promise<unknown> = async () => {}) {
    // The process's own clock and timers, faked.
    vi.useFakeTimers();
    const run = vi.fn(check);
    return { run, checks: new AutomaticUpdateChecks({ check: run }) };
  }

  it("is off by default and makes no request", async () => {
    const { run, checks } = schedule();
    expect(checks.enabled).toBe(false);
    checks.set(true);
    expect(checks.enabled).toBe(true);
    checks.set(false);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS * 3);
    expect(run).not.toHaveBeenCalled();
  });

  it("checks shortly after start and then once a day while on", async () => {
    const { run, checks } = schedule();
    checks.set(true);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_DELAY_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS - 1);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("stops when turned off, and turning it on again never checks sooner than a day", async () => {
    const { run, checks } = schedule();
    checks.set(true);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_DELAY_MS);
    expect(run).toHaveBeenCalledOnce();
    checks.set(false);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS * 2);
    expect(run).toHaveBeenCalledOnce();
    // A day has passed since the last check, so the next one is due at once.
    checks.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    // Toggling again right away does not start another.
    checks.set(false);
    checks.set(true);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS - 1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("runs one check at a time and keeps going after a failure", async () => {
    let finish: () => void = () => {};
    const { run, checks } = schedule(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    checks.set(true);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_DELAY_MS);
    expect(run).toHaveBeenCalledOnce();
    // Toggling while a check is in flight starts no second one, however long it takes.
    checks.set(false);
    checks.set(true);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS * 2);
    expect(run).toHaveBeenCalledOnce();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    // The check that hung for two days was the last one, so the next is due now.
    expect(run).toHaveBeenCalledTimes(2);

    run.mockImplementation(async () => {
      throw new Error("unreachable");
    });
    finish();
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_CHECK_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(4);
  });
});
