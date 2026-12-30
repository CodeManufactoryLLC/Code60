import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { spawnOwnedProcess } from "../platform/index.js";
import { InternetAccess, quickTunnel } from "./internet-access.js";

it("publishes only a registered, email-protected helper address and disposes its private state", async () => {
  const root = await mkdtemp(join(tmpdir(), "desktop-link-"));
  const email = "owner@example.org";
  try {
    for (const scenario of ["protected", "not protected", "different hostname", "open API"]) {
      const protectedLink = scenario !== "not protected";
      const hostname = scenario === "different hostname" ? "other" : "sample";
      const tunnel = quickTunnel(
        root,
        async (argv, cwd, env, options) => {
          expect(argv.slice(-4)).toEqual([
            "--url",
            "http://127.0.0.1:42912",
            "--allowed-mail",
            email,
          ]);
          expect(options).toEqual({ endWithOwner: true, privateArguments: true });
          expect(env?.HOME).toBe(cwd);
          expect(env?.TUNNEL_TOKEN).toBeUndefined();
          expect(env?.TUNNEL_HTTP_HOST_HEADER).toBe(
            scenario === "protected" ? "private.invalid" : undefined,
          );
          expect(argv).not.toContain("private.invalid");
          const notice = protectedLink
            ? "Your protected quick Tunnel has been created!"
            : "Your quick Tunnel has been created!";
          const output = [
            notice,
            "| https://sample.trycloudflare.com |",
            "Registered tunnel connection",
          ].join("\n");
          return spawnOwnedProcess(
            [process.execPath, "-e", `console.error(${JSON.stringify(output)})`],
            cwd,
            env,
            options,
          );
        },
        async (url, init) => {
          expect(init?.redirect).toBe("manual");
          if (init?.method === "HEAD")
            return new Response(null, {
              status: 302,
              headers: {
                Location: `https://login.trycloudflare.com/authorize?hostname=${hostname}.trycloudflare.com`,
              },
            });
          expect(url).toBe("https://sample.trycloudflare.com/api/connect");
          return new Response(null, { status: scenario === "open API" ? 200 : 401 });
        },
      );
      const handle = await tunnel(
        42912,
        email,
        scenario === "protected" ? "private.invalid" : undefined,
      );
      const result = await handle.origin.catch(() => "rejected");
      expect(result).toBe(
        scenario === "protected" ? "https://sample.trycloudflare.com" : "rejected",
      );
      await handle.exited;
      expect(await readdir(root)).toEqual([]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("shuts down while waiting for public DNS, without publishing a late link", async () => {
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    release = resolve;
  });
  let stopped = false;
  const access = new InternetAccess(
    async () => {
      release();
      return {
        origin: new Promise<string>(() => {}),
        exited: new Promise<void>(() => {}),
        stop: async () => {
          stopped = true;
        },
      };
    },
    () => () => {
      throw Error("Unexpected request");
    },
    async () => {},
  );
  const result = access.set("owner@example.org", () => {}).catch(() => null);
  await started;
  expect(access.status()).toEqual({ state: "starting" });
  await access.close();
  expect(await result).toBeNull();
  expect(stopped).toBe(true);
  expect(access.status()).toEqual({ state: "disabled" });
});

it.each([
  ["address", "public address did not become reachable"],
  ["verification", "could not verify Cloudflare email protection"],
] as const)("closes an unverified link and identifies a timeout at %s", async (step, reason) => {
  const startupBudget = 15 * 60_000;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let closed = false;
  const access = new InternetAccess(
    async () => ({
      get origin() {
        ready();
        return new Promise<string>(() => {});
      },
      exited: new Promise<void>(() => {}),
      waitingFor: () => step,
      stop: async () => {
        closed = true;
      },
    }),
    () => () => {
      throw Error("Unexpected request");
    },
    async () => {},
  );
  try {
    const result = expect(access.set("owner@example.org", () => {})).rejects.toThrow(reason);
    await waiting;
    await vi.advanceTimersByTimeAsync(startupBudget);
    await result;
    expect(closed).toBe(true);
    expect(access.status()).toEqual({
      state: "unavailable",
      error: expect.stringContaining(reason),
    });
  } finally {
    await access.close();
    vi.useRealTimers();
  }
});

it("cancels verification from the local owner and releases the listener before restarting", async () => {
  let resolve!: () => void;
  const waiting = new Promise<void>((ready) => {
    resolve = ready;
  });
  const origin = "https://owner.trycloudflare.com";
  let attempts = 0;
  let released = 0;
  const access = new InternetAccess(
    async () => ({
      origin: attempts++ === 0 ? new Promise<string>(() => resolve()) : Promise.resolve(origin),
      exited: new Promise<void>(() => {}),
      stop: async () => {
        released++;
      },
    }),
    () => () => {},
    async () => {},
  );
  try {
    const starting = access.set("owner@example.org", () => {});
    await waiting;
    await access.set(null, () => {});
    await starting;
    expect(access.status()).toEqual({ state: "disabled" });
    expect(released).toBe(1);
    await access.set("owner@example.org", () => {});
    expect(access.active(origin)).toBe(true);
  } finally {
    await access.close();
  }
  expect(released).toBe(2);
});
