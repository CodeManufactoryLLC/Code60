import { describe, expect, it } from "vitest";
import { GithubKeychainError, GithubService } from "../src/application/github.js";
import { githubDeviceLogin } from "../src/application/github-device.js";
import { GithubError } from "../src/application/github-port.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import {
  fakeGithub,
  fakeKeychain,
  GITHUB_KEYCHAIN_KEY,
  json,
  pullFixture,
} from "./support/fake-github.js";
import { waitForCondition } from "./support/poll.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const ACCESS = syntheticSecret("ghu", "sign", "in", "access");
const REFRESH = syntheticSecret("ghr", "sign", "in", "refresh");
const RENEWED = syntheticSecret("ghu", "sign", "in", "renewed");
const RENEWED_REFRESH = syntheticSecret("ghr", "sign", "in", "renewed");
const DEVICE = syntheticSecret("device", "code", "fixture");
/** A personal access token an earlier release stored in the keychain. */
const LEGACY = syntheticSecret("github", "pat", "sign", "in", "legacy");
const APP = { clientId: "Iv23liFixture", slug: "code60-fixture" };
const START = Date.parse("2026-12-05T12:00:00Z");

const deviceCode = (extra: Record<string, unknown> = {}) =>
  json({
    device_code: DEVICE,
    user_code: "WDJB-MJHT",
    verification_uri: "https://evil.example/device",
    expires_in: 900,
    interval: 5,
    ...extra,
  });
const granted = (access = ACCESS, refresh = REFRESH, expiresIn = 28_800) =>
  json({
    access_token: access,
    expires_in: expiresIn,
    refresh_token: refresh,
    refresh_token_expires_in: 15_811_200,
    token_type: "bearer",
    scope: "",
  });

/** GitHub's login origin answers from a script; the API accepts the signed-in tokens. */
function harness(
  options: { keychain?: ReturnType<typeof fakeKeychain>; app?: typeof APP | null } = {},
) {
  const keychain = options.keychain ?? fakeKeychain();
  const clock = { now: START };
  const routes = {
    "/user": () => json({ login: "octo", name: "Octo Cat" }),
    "/repos/acme/widgets/pulls": () => json([pullFixture(1)]),
    "/repos/acme/widgets/issues": () => json([]),
  };
  const api = { [ACCESS]: fakeGithub(ACCESS, routes), [RENEWED]: fakeGithub(RENEWED, routes) };
  const login: { path: string; form: URLSearchParams; headers: Headers; method: string }[] = [];
  const answers: (() => Response | Promise<Response>)[] = [];
  const network: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.origin === "https://github.com") {
      login.push({
        path: url.pathname,
        form: new URLSearchParams(String(init?.body ?? "")),
        headers,
        method: init?.method ?? "GET",
      });
      const next = answers.shift();
      return next ? next() : json({ error: "unexpected_request" }, 400);
    }
    const bearer = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const target = api[bearer] ?? api[ACCESS];
    if (!target) throw new Error("no fake API");
    return target.network(input, init);
  };
  /** Each wait between polls holds until the test lets it pass. */
  const waits: { ms: number; pass: () => void }[] = [];
  const service = new GithubService({
    credentials: keychain.port,
    fetch: network,
    originUrl: async () => "git@github.com:acme/widgets.git",
    now: () => clock.now,
    app: options.app === undefined ? APP : options.app,
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        waits.push({ ms, pass: resolve });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  });
  /** Let the pending wait pass, then wait until the poll it led to has been answered. */
  const poll = async () => {
    const wait = await waitForCondition(
      "a wait between polls",
      () => waits.shift(),
      UNIT_CONDITION_WAIT_MS,
    );
    const answered = login.length + 1;
    wait.pass();
    await waitForCondition("the poll", () => login.length >= answered, UNIT_CONDITION_WAIT_MS);
    return wait.ms;
  };
  const signedIn = (state = "connected") =>
    waitForCondition(
      "the sign-in to finish",
      async () => {
        const connection = await service.connection({ action: "status" });
        return connection.status === state && !connection.signIn && connection;
      },
      UNIT_CONDITION_WAIT_MS,
    );
  return { service, keychain, clock, api, login, answers, waits, poll, signedIn };
}

describe("githubDeviceLogin", () => {
  it("sends only the public Client ID, as a form POST to the fixed login origin", async () => {
    const login: { path: string; form: URLSearchParams; headers: Headers; method: string }[] = [];
    const network: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      login.push({
        path: url.pathname,
        form: new URLSearchParams(String(init?.body)),
        headers: new Headers(init?.headers),
        method: String(init?.method),
      });
      expect(init?.redirect).toBe("error");
      return deviceCode();
    };
    const code = await githubDeviceLogin(network, APP.clientId, () => START).start();
    expect(code).toEqual({
      deviceCode: DEVICE,
      userCode: "WDJB-MJHT",
      interval: 5,
      expiresAt: START + 900_000,
    });
    const [request] = login;
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/login/device/code");
    expect([...(request?.form ?? [])]).toEqual([["client_id", APP.clientId]]);
    expect(request?.headers.get("authorization")).toBeNull();
    expect(request?.headers.get("accept")).toBe("application/json");
  });

  it("reads each poll answer, and refuses unexpected or malformed ones", async () => {
    const answer = (value: unknown, status = 200) => {
      const network: typeof fetch = async () => json(value, status);
      return githubDeviceLogin(network, APP.clientId, () => START).poll(DEVICE);
    };
    expect(await answer({ error: "authorization_pending" })).toEqual({ state: "pending" });
    expect(await answer({ error: "slow_down", interval: 10 })).toEqual({
      state: "slow-down",
      interval: 10,
    });
    expect(await answer({ error: "access_denied" })).toEqual({ state: "denied" });
    expect(await answer({ error: "expired_token" })).toEqual({ state: "expired" });
    await expect(answer({ error: "device_flow_disabled" })).rejects.toMatchObject({
      problem: "invalid-response",
    });
    await expect(answer({ access_token: "has space" })).rejects.toBeInstanceOf(GithubError);
    await expect(answer({}, 502)).rejects.toMatchObject({ problem: "network" });
    const offline = githubDeviceLogin(
      async () => {
        throw new Error("offline");
      },
      APP.clientId,
      () => START,
    );
    await expect(offline.start()).rejects.toMatchObject({ problem: "network" });
  });

  it("refuses a malformed user code instead of showing it", async () => {
    const network: typeof fetch = async () => deviceCode({ user_code: "<b>CLICK</b>" });
    await expect(
      githubDeviceLogin(network, APP.clientId, () => START).start(),
    ).rejects.toMatchObject({ problem: "invalid-response" });
  });

  it("renews without a client secret and reports a refused renewal as unauthorized", async () => {
    const forms: URLSearchParams[] = [];
    let answer = granted(RENEWED, RENEWED_REFRESH);
    const network: typeof fetch = async (_input, init) => {
      forms.push(new URLSearchParams(String(init?.body)));
      return answer;
    };
    const login = githubDeviceLogin(network, APP.clientId, () => START);
    expect(await login.refresh(REFRESH)).toEqual({
      kind: "app",
      accessToken: RENEWED,
      expiresAt: START + 28_800_000,
      refreshToken: RENEWED_REFRESH,
      refreshExpiresAt: START + 15_811_200_000,
    });
    expect(Object.fromEntries(forms[0] ?? [])).toEqual({
      client_id: APP.clientId,
      grant_type: "refresh_token",
      refresh_token: REFRESH,
    });
    answer = json({ error: "bad_refresh_token" });
    await expect(login.refresh(REFRESH)).rejects.toMatchObject({ problem: "unauthorized" });
  });
});

describe("GithubService sign-in", () => {
  it("offers no sign-in without a registered app", async () => {
    const { service, login } = harness({ app: null });
    const state = await service.connection({ action: "status" });
    expect(state).toEqual({ status: "missing", account: null, problem: null });
    await expect(service.connection({ action: "sign-in" })).rejects.toThrow(
      "This build of Code60 has no GitHub App to sign in with.",
    );
    expect(login).toHaveLength(0);
  });

  it("signs in with a code the user enters, then stores and uses the app token", async () => {
    const { service, keychain, login, answers, poll, signedIn, api } = harness();
    expect(await service.connection({ action: "status" })).toMatchObject({
      status: "missing",
      app: { slug: APP.slug },
    });
    answers.push(() => deviceCode());
    const waiting = await service.connection({ action: "sign-in" });
    expect(waiting.signIn).toEqual({
      state: "waiting",
      userCode: "WDJB-MJHT",
      expiresAt: "2026-12-05T12:15:00.000Z",
    });
    // The device code and GitHub's verification URL stay in the backend.
    expect(JSON.stringify(waiting)).not.toContain(DEVICE);
    expect(JSON.stringify(waiting)).not.toContain("evil.example");

    answers.push(() => json({ error: "authorization_pending" }));
    expect(await poll()).toBe(5_000);
    answers.push(() => json({ error: "slow_down", interval: 10 }));
    expect(await poll()).toBe(5_000);
    answers.push(() => granted());
    // GitHub asked for a longer interval: the next poll waits that long.
    expect(await poll()).toBe(10_000);

    const state = await signedIn();
    expect(state).toEqual({
      status: "connected",
      account: { login: "octo", name: "Octo Cat" },
      problem: null,
      token: { expiresAt: "2027-06-06T12:00:00.000Z" },
      app: { slug: APP.slug },
    });
    expect(JSON.stringify(state)).not.toContain(ACCESS);
    expect(JSON.stringify(state)).not.toContain(REFRESH);
    expect(keychain.secret()).toMatch(/^code60-app \{/);
    expect(login.map((request) => request.form.get("grant_type"))).toEqual([
      null,
      "urn:ietf:params:oauth:grant-type:device_code",
      "urn:ietf:params:oauth:grant-type:device_code",
      "urn:ietf:params:oauth:grant-type:device_code",
    ]);
    for (const request of login) {
      expect(request.form.get("client_secret")).toBeNull();
      expect(request.headers.get("authorization")).toBeNull();
    }

    const overview = await service.overview("/repo");
    expect(overview.state).toBe("ready");
    expect(api[ACCESS]?.requests.at(-1)?.authorization).toBe(`Bearer ${ACCESS}`);
  });

  it("reports a refused or expired code, and stops polling when cancelled", async () => {
    const { service, answers, poll, waits, login } = harness();
    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    answers.push(() => json({ error: "access_denied" }));
    await poll();
    const denied = await waitForCondition(
      "the refusal",
      async () => {
        const state = await service.connection({ action: "status" });
        return state.signIn?.state === "failed" && state;
      },
      UNIT_CONDITION_WAIT_MS,
    );
    expect(denied.signIn).toEqual({ state: "failed", reason: "denied" });
    expect(waits).toHaveLength(0);

    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    await waitForCondition(
      "a wait between polls",
      () => waits.length === 1,
      UNIT_CONDITION_WAIT_MS,
    );
    const cancelled = await service.connection({ action: "cancel-sign-in" });
    expect(cancelled.signIn).toBeUndefined();
    const asked = login.length;
    waits.shift()?.pass();
    expect(login).toHaveLength(asked);
  });

  it.each(["unavailable", "locked"] as const)(
    "needs consent before keeping a sign-in in memory when the keychain is %s, and drops it on disconnect",
    async (status) => {
      const keychain = fakeKeychain(status);
      const { service, login, answers, poll, signedIn } = harness({ keychain });
      expect((await service.connection({ action: "status" })).status).toBe(status);
      await expect(service.connection({ action: "sign-in" })).rejects.toBeInstanceOf(
        GithubKeychainError,
      );
      expect(login).toHaveLength(0);
      answers.push(() => deviceCode());
      await service.connection({ action: "sign-in", temporary: true });
      answers.push(() => granted());
      await poll();
      expect(await signedIn("temporary")).toMatchObject({
        token: { expiresAt: "2027-06-06T12:00:00.000Z" },
      });
      expect(keychain.secrets.size).toBe(0);
      expect((await service.overview("/repo")).state).toBe("ready");
      // The memory copy goes either way; a locked keychain cannot confirm it holds nothing.
      const disconnect = service.connection({ action: "disconnect" });
      if (status === "locked")
        await expect(disconnect).rejects.toThrow("Could not remove the GitHub sign-in");
      else expect((await disconnect).status).toBe(status);
      expect((await service.overview("/repo")).state).toBe("not-connected");
    },
  );

  it("gives the Factory's push the renewed token when the sign-in is about to expire", async () => {
    const { service, clock, answers, poll, signedIn } = harness();
    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    answers.push(() => granted());
    await poll();
    await signedIn();
    expect(await service.factoryPushCredential("/repo")).toEqual({
      token: ACCESS,
      repository: { owner: "acme", name: "widgets" },
    });
    clock.now += 28_800_000 - 60_000;
    answers.push(() => granted(RENEWED, RENEWED_REFRESH));
    expect(await service.factoryPushCredential("/repo")).toEqual({
      token: RENEWED,
      repository: { owner: "acme", name: "widgets" },
    });
  });

  it("renews an expiring token once for every caller and stores the new pair", async () => {
    const { service, keychain, clock, answers, poll, signedIn, login, api } = harness();
    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    answers.push(() => granted());
    await poll();
    await signedIn();

    clock.now += 28_800_000 - 60_000;
    let answer: (response: Response) => void = () => undefined;
    answers.push(() => new Promise<Response>((resolve) => (answer = resolve)));
    const reads = [service.overview("/repo"), service.overview("/repo")];
    await waitForCondition("the renewal", () => login.length === 3, UNIT_CONDITION_WAIT_MS);
    answer(granted(RENEWED, RENEWED_REFRESH));
    for (const overview of await Promise.all(reads)) expect(overview.state).toBe("ready");

    expect(login).toHaveLength(3);
    expect(Object.fromEntries(login[2]?.form ?? [])).toEqual({
      client_id: APP.clientId,
      grant_type: "refresh_token",
      refresh_token: REFRESH,
    });
    expect(keychain.secret()).toContain(RENEWED_REFRESH);
    expect(api[RENEWED]?.requests.length).toBeGreaterThan(0);
  });

  it("keeps the old token while it lasts when a renewal fails, then asks to sign in again", async () => {
    const { service, clock, answers, poll, signedIn } = harness();
    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    answers.push(() => granted());
    await poll();
    await signedIn();

    clock.now += 28_800_000 - 60_000;
    answers.push(() => json({}, 503));
    expect((await service.overview("/repo")).state).toBe("ready");

    clock.now += 120_000;
    answers.push(() => json({ error: "bad_refresh_token" }));
    expect((await service.overview("/repo")).state).toBe("not-connected");
    answers.push(() => json({ error: "bad_refresh_token" }));
    expect(await service.connection({ action: "status" })).toMatchObject({
      status: "connected",
      account: null,
      problem: "unauthorized",
    });
  });

  it("drops a waiting sign-in when the user disconnects", async () => {
    const { service, answers, waits, login } = harness();
    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    await waitForCondition(
      "a wait between polls",
      () => waits.length === 1,
      UNIT_CONDITION_WAIT_MS,
    );
    const state = await service.connection({ action: "disconnect" });
    expect(state.signIn).toBeUndefined();
    expect(state.status).toBe("missing");
    const asked = login.length;
    waits.shift()?.pass();
    expect(login).toHaveLength(asked);
  });

  it("never sends a personal access token an earlier release stored, and signing in replaces it", async () => {
    const keychain = fakeKeychain();
    keychain.secrets.set(GITHUB_KEYCHAIN_KEY, LEGACY);
    const { service, api, login, answers, poll, signedIn } = harness({ keychain });
    expect(await service.connection({ action: "status" })).toEqual({
      status: "connected",
      account: null,
      problem: "unauthorized",
      app: { slug: APP.slug },
    });
    expect((await service.overview("/repo")).state).toBe("not-connected");
    await expect(service.tool("code60_github_issues", {}, "/repo")).rejects.toThrow(
      "GitHub is not connected",
    );
    await expect(service.factoryPushCredential("/repo")).rejects.toThrow("GitHub is not connected");
    // Neither GitHub's API nor its login origin was asked anything.
    expect(api[ACCESS]?.requests).toEqual([]);
    expect(login).toEqual([]);

    answers.push(() => deviceCode());
    await service.connection({ action: "sign-in" });
    answers.push(() => granted());
    await poll();
    expect(await signedIn()).toMatchObject({
      status: "connected",
      account: { login: "octo" },
      problem: null,
    });
    expect(keychain.secret()).toMatch(/^code60-app \{/);
    expect(keychain.secret()).not.toContain(LEGACY);
    expect((await service.overview("/repo")).state).toBe("ready");
    const sent = [...(api[ACCESS]?.requests ?? []), ...(api[RENEWED]?.requests ?? [])];
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) expect(request.authorization).toBe(`Bearer ${ACCESS}`);
    for (const request of login) expect(JSON.stringify([...request.form])).not.toContain(LEGACY);
  });
});
