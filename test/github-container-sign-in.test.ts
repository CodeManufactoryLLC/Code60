// The GitHub sign-in kept in a Code60 container's private storage (SEC-4.5.1, SEC-4.5.10).
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GithubKeychainError, GithubService } from "../src/application/github.js";
import { GITHUB_SIGN_IN_FORMAT } from "../src/application/github-sign-in-file.js";
import { hostPlatform } from "../src/platform/index.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { fakeGithub, fakeKeychain, json, pullFixture } from "./support/fake-github.js";
import { waitForCondition } from "./support/poll.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const ACCESS = syntheticSecret("ghu", "container", "access");
const REFRESH = syntheticSecret("ghr", "container", "refresh");
const RENEWED = syntheticSecret("ghu", "container", "renewed");
const RENEWED_REFRESH = syntheticSecret("ghr", "container", "renewed");
const DEVICE = syntheticSecret("device", "container", "code");
const APP = { clientId: "Iv23liFixture", slug: "code60-fixture" };
const START = Date.parse("2026-12-15T12:00:00Z");
const TOKENS = [ACCESS, REFRESH, RENEWED, RENEWED_REFRESH];

const deviceCode = () =>
  json({
    device_code: DEVICE,
    user_code: "WDJB-MJHT",
    verification_uri: "https://github.com/login/device",
    expires_in: 900,
    interval: 5,
  });
const granted = (access = ACCESS, refresh = REFRESH) =>
  json({
    access_token: access,
    expires_in: 28_800,
    refresh_token: refresh,
    refresh_token_expires_in: 15_811_200,
    token_type: "bearer",
    scope: "",
  });

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** A private temporary directory standing in for `$XDG_STATE_HOME/code60`. */
async function stateRoot() {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "code60-github-container-")));
  roots.push(root);
  return root;
}

/**
 * A backend in a container with no keychain (or `keychain`): GitHub's login origin answers from a
 * script, and its API accepts the signed-in tokens. `container: false` is a backend outside one.
 */
function harness(
  directory: string,
  options: {
    container?: boolean;
    keychain?: ReturnType<typeof fakeKeychain>;
    clock?: { now: number };
    /** Runs before the API answers each request, with the bearer token it carried. */
    onApi?: (bearer: string) => void;
  } = {},
) {
  const keychain = options.keychain ?? fakeKeychain("unavailable");
  const clock = options.clock ?? { now: START };
  const routes = {
    "/user": () => json({ login: "octo", name: "Octo Cat" }),
    "/repos/acme/widgets/pulls": () => json([pullFixture(1)]),
    "/repos/acme/widgets/issues": () => json([]),
  };
  const api = { [ACCESS]: fakeGithub(ACCESS, routes), [RENEWED]: fakeGithub(RENEWED, routes) };
  const login: URLSearchParams[] = [];
  const answers: (() => Response)[] = [];
  const network: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "https://github.com") {
      login.push(new URLSearchParams(String(init?.body ?? "")));
      return answers.shift()?.() ?? json({ error: "unexpected_request" }, 400);
    }
    const bearer = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    options.onApi?.(bearer);
    const target = api[bearer] ?? api[ACCESS];
    if (!target) throw new Error("no fake API");
    return target.network(input, init);
  };
  const waits: (() => void)[] = [];
  const service = new GithubService({
    credentials: keychain.port,
    ...(options.container === false ? {} : { containerDirectory: directory }),
    fetch: network,
    originUrl: async () => "git@github.com:acme/widgets.git",
    now: () => clock.now,
    app: APP,
    sleep: (_ms, signal) =>
      new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        waits.push(resolve);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  });
  /** Sign in through the device flow with `action`'s consent, and wait for it to be kept. */
  const signIn = async (
    action: { temporary?: boolean; container?: boolean },
    status: "container" | "temporary" | "connected",
  ) => {
    answers.push(deviceCode);
    await service.connection({ action: "sign-in", ...action });
    const wait = await waitForCondition("a poll wait", () => waits.shift(), UNIT_CONDITION_WAIT_MS);
    answers.push(() => granted());
    wait();
    return waitForCondition(
      "the sign-in to be kept",
      async () => {
        const state = await service.connection({ action: "status" });
        return state.status === status && !state.signIn && state;
      },
      UNIT_CONDITION_WAIT_MS,
    );
  };
  return { service, keychain, clock, api, login, answers, signIn };
}

const file = (directory: string) => join(directory, "sign-in.json");
const exists = (path: string) =>
  fs.lstat(path).then(
    () => true,
    () => false,
  );

/** Private to its owner: mode 0700 or 0600 on POSIX; Windows judges its access list. */
async function expectPrivate(path: string, mode: number) {
  const entry = await fs.lstat(path);
  if (hostPlatform().permissionModes) expect(entry.mode & 0o777).toBe(mode);
  else expect(hostPlatform().ownerOnly(path, entry)).toBe(true);
}

describe("GitHub sign-in in a Code60 container's private storage (SEC-4.5.1)", () => {
  it("needs consent, then keeps the sign-in in an owner-only file and never returns it", async () => {
    const directory = join(await stateRoot(), "github");
    const { service, login, signIn } = harness(directory);
    expect(await service.connection({ action: "status" })).toEqual({
      status: "unavailable",
      account: null,
      problem: null,
      app: { slug: APP.slug },
      containerStorage: true,
    });
    // Without consent nothing is asked of GitHub and nothing is written.
    const refused = service.connection({ action: "sign-in" });
    await expect(refused).rejects.toBeInstanceOf(GithubKeychainError);
    await expect(refused).rejects.toThrow("this container's private storage");
    await expect(
      service.connection({ action: "sign-in", container: true, temporary: true }),
    ).rejects.toThrow("Choose one place");
    expect(login).toHaveLength(0);
    expect(await exists(directory)).toBe(false);

    const state = await signIn({ container: true }, "container");
    expect(state).toEqual({
      status: "container",
      account: { login: "octo", name: "Octo Cat" },
      problem: null,
      token: { expiresAt: "2027-06-16T12:00:00.000Z" },
      app: { slug: APP.slug },
      containerStorage: true,
    });
    for (const secret of TOKENS) expect(JSON.stringify(state)).not.toContain(secret);
    await expectPrivate(directory, 0o700);
    await expectPrivate(file(directory), 0o600);
    // The access token, the refresh token and when each expires; nothing else.
    expect(JSON.parse(await fs.readFile(file(directory), "utf8"))).toEqual({
      format: GITHUB_SIGN_IN_FORMAT,
      accessToken: ACCESS,
      expiresAt: START + 28_800_000,
      refreshToken: REFRESH,
      refreshExpiresAt: START + 15_811_200_000,
    });
    expect((await fs.readdir(directory)).sort()).toEqual(["sign-in.json"]);
    expect((await service.overview("/repo")).state).toBe("ready");
  });

  it("survives a backend restart, and signing out deletes the file", async () => {
    const directory = join(await stateRoot(), "github");
    const first = harness(directory);
    await first.signIn({ container: true }, "container");

    const restarted = harness(directory);
    const state = await restarted.service.connection({ action: "status" });
    expect(state).toMatchObject({
      status: "container",
      account: { login: "octo" },
      problem: null,
    });
    expect((await restarted.service.overview("/repo")).state).toBe("ready");
    expect(restarted.api[ACCESS]?.requests.at(-1)?.authorization).toBe(`Bearer ${ACCESS}`);
    // No new sign-in was needed.
    expect(restarted.login).toHaveLength(0);

    expect(await restarted.service.connection({ action: "disconnect" })).toMatchObject({
      status: "unavailable",
      account: null,
    });
    expect(await exists(file(directory))).toBe(false);
    expect((await restarted.service.overview("/repo")).state).toBe("not-connected");
    expect((await harness(directory).service.connection({ action: "status" })).status).toBe(
      "unavailable",
    );
  });

  it("writes the rotated pair to the file before the renewed token is used (SEC-4.5.10)", async () => {
    const directory = join(await stateRoot(), "github");
    const clock = { now: START };
    const seen: string[] = [];
    const { service, answers, signIn } = harness(directory, {
      clock,
      onApi: (bearer) => {
        // Whatever sends the renewed token, the file already holds it and its refresh token.
        if (bearer === RENEWED) seen.push(readFileSync(file(directory), "utf8"));
      },
    });
    await signIn({ container: true }, "container");
    clock.now += 28_800_000 - 60_000;
    answers.push(() => granted(RENEWED, RENEWED_REFRESH));
    expect((await service.overview("/repo")).state).toBe("ready");
    expect(seen.length).toBeGreaterThan(0);
    for (const text of seen) {
      expect(JSON.parse(text)).toMatchObject({
        accessToken: RENEWED,
        refreshToken: RENEWED_REFRESH,
      });
    }
    // A restarted backend continues with the rotated pair, not the spent one.
    const restarted = harness(directory, { clock });
    expect((await restarted.service.factoryPushCredential("/repo")).token).toBe(RENEWED);
    expect(restarted.login).toHaveLength(0);
  });

  it("deletes the file when GitHub refuses the expired sign-in", async () => {
    const directory = join(await stateRoot(), "github");
    const clock = { now: START };
    const { service, answers, signIn } = harness(directory, { clock });
    await signIn({ container: true }, "container");
    clock.now += 28_800_000 + 60_000;
    answers.push(() => json({ error: "bad_refresh_token" }));
    expect(await service.connection({ action: "status" })).toMatchObject({
      account: null,
      problem: "unauthorized",
    });
    expect(await exists(file(directory))).toBe(false);
    expect((await service.connection({ action: "status" })).status).toBe("unavailable");
  });

  it("keeps a sign-in in RAM instead when the person chooses Until Restart", async () => {
    const directory = join(await stateRoot(), "github");
    const { service, signIn } = harness(directory);
    await signIn({ temporary: true }, "temporary");
    expect(await exists(directory)).toBe(false);
    expect((await service.overview("/repo")).state).toBe("ready");
  });

  it("uses the keychain where one works, even in a container", async () => {
    const directory = join(await stateRoot(), "github");
    const keychain = fakeKeychain();
    const { signIn } = harness(directory, { keychain });
    await signIn({ container: true }, "connected");
    expect(keychain.secret()).toContain(ACCESS);
    expect(await exists(file(directory))).toBe(false);
  });

  it.skipIf(hostPlatform().os === "win32")(
    "refuses a link at the file's path, and signing out removes only the link",
    async () => {
      const root = await stateRoot();
      const directory = join(root, "github");
      const elsewhere = join(root, "elsewhere.json");
      const original = JSON.stringify({
        format: 1,
        accessToken: ACCESS,
        expiresAt: null,
        refreshToken: null,
        refreshExpiresAt: null,
      });
      await fs.writeFile(elsewhere, original, { mode: 0o600 });
      await fs.mkdir(directory, { mode: 0o700 });
      await fs.symlink(elsewhere, file(directory));
      const { service, login, api } = harness(directory);
      // The link is never followed: the sign-in is reported as rejected and nothing is sent.
      expect(await service.connection({ action: "status" })).toMatchObject({
        status: "container",
        account: null,
        problem: "unauthorized",
      });
      expect(api[ACCESS]?.requests).toEqual([]);
      await expect(service.connection({ action: "sign-in", container: true })).rejects.toThrow(
        "not a private file of this user",
      );
      expect(login).toHaveLength(0);
      expect(await fs.readFile(elsewhere, "utf8")).toBe(original);
      expect((await service.connection({ action: "disconnect" })).status).toBe("unavailable");
      expect(await exists(file(directory))).toBe(false);
      expect(await fs.readFile(elsewhere, "utf8")).toBe(original);
    },
  );

  it("never changes a file a newer Code60 wrote", async () => {
    const directory = join(await stateRoot(), "github");
    const { service, login, signIn } = harness(directory);
    await signIn({ container: true }, "container");
    const asked = login.length;
    const newer = JSON.stringify({ format: GITHUB_SIGN_IN_FORMAT + 1, accessToken: ACCESS });
    await fs.writeFile(file(directory), newer);
    expect(await service.connection({ action: "status" })).toMatchObject({
      status: "container",
      problem: "unauthorized",
    });
    await expect(service.connection({ action: "sign-in", container: true })).rejects.toThrow(
      "A newer version of Code60",
    );
    expect(login).toHaveLength(asked);
    expect(await fs.readFile(file(directory), "utf8")).toBe(newer);
  });
});

describe("GitHub sign-in outside a Code60 container", () => {
  it("never keeps the sign-in in a file, and refuses consent to one", async () => {
    const directory = join(await stateRoot(), "github");
    const { service, login, signIn } = harness(directory, { container: false });
    const state = await service.connection({ action: "status" });
    expect(state).toEqual({
      status: "unavailable",
      account: null,
      problem: null,
      app: { slug: APP.slug },
    });
    await expect(service.connection({ action: "sign-in" })).rejects.toThrow(
      "Keep the sign-in in memory until the backend restarts.",
    );
    await expect(service.connection({ action: "sign-in", container: true })).rejects.toThrow(
      "not running in its container",
    );
    expect(login).toHaveLength(0);
    await signIn({ temporary: true }, "temporary");
    expect(await exists(directory)).toBe(false);
  });

  it("ignores a sign-in file it finds", async () => {
    const directory = join(await stateRoot(), "github");
    await harness(directory).signIn({ container: true }, "container");
    const outside = harness(directory, { container: false });
    expect(await outside.service.connection({ action: "status" })).toMatchObject({
      status: "unavailable",
      account: null,
      problem: null,
    });
    expect((await outside.service.overview("/repo")).state).toBe("not-connected");
    expect(outside.api[ACCESS]?.requests).toEqual([]);
  });
});
