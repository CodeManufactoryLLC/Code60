import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { encodeMcpText } from "../contracts/index.js";
import { hostPlatform, readPrivateJson } from "../platform/index.js";
import { pairingControl } from "./pairing.js";
import { managementRequest, startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const owned: { directory: string; gateway: Awaited<ReturnType<typeof startGateway>> }[] = [];
afterEach(async () => {
  for (const fixture of owned.splice(0)) {
    await fixture.gateway.stop();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});
async function fixture(
  developmentAssets?: string,
  requirePairing?: boolean,
  developmentPort?: number,
  refreshPath?: (signal: AbortSignal) => Promise<void>,
) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-gateway-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  await writeFile(
    join(assets, "icon.gif"),
    Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"),
  );
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
  };
  if (requirePairing !== undefined) {
    await mkdir(join(directory, "state/code60/gateway"), { recursive: true, mode: 0o700 });
    await writeFile(
      join(directory, "state/code60/gateway/settings.json"),
      JSON.stringify({ roots: [directory], requirePairing }),
      { mode: 0o600 },
    );
  }
  const gateway = await startGateway({
    env,
    assets,
    roots: [directory],
    ...(developmentAssets ? { developmentAssets } : {}),
    ...(developmentPort === undefined ? {} : { developmentPort }),
    ...(refreshPath ? { refreshPath } : {}),
  });
  owned.push({ directory, gateway });
  return { directory, gateway, env };
}
/**
 * The test below saves, replays and resets a 1 MiB file with durable writes. Passing CI runs take
 * 1.8 to 4.6 s, so this is three times the slowest; Windows keeps its own budget (vitest.config.ts).
 * It is not in test/support/budgets.ts, which a test in `src` may not import.
 */
const LARGE_FILE_BUDGET_MS = hostPlatform().os === "win32" ? 60_000 : 15_000;
it(
  "fences exact-text MCP management, keeps definitions out of snapshots and fits a one-MiB file on the wire",
  async () => {
    const { directory, gateway } = await fixture();
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${gateway.origin}${path}`, {
        method: "POST",
        headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
    const auth = {
      "X-Code60-Session": session.token,
      "X-Code60-Generation": String(session.generation),
      "X-Code60-Client": crypto.randomUUID(),
    };
    const operation = (operation: string, value?: unknown) =>
      post(
        "/api/operation",
        { id: crypto.randomUUID(), operation, ...(value === undefined ? {} : { value }) },
        auth,
      );
    const events = new AbortController();
    let draining: Promise<void> | undefined;
    try {
      const stream = await fetch(`${gateway.origin}/api/events`, {
        headers: auth,
        signal: events.signal,
      });
      const reader = stream.body?.getReader();
      if (!reader) throw new Error("Missing browser event stream");
      // A real page consumes its stream. Dropping an unread fetch body lets GC detach the page.
      draining = (async () => {
        try {
          while (!(await reader.read()).done) {
            /* consume authenticated notices */
          }
        } catch {
          if (!events.signal.aborted) throw new Error("Browser event stream ended unexpectedly");
        } finally {
          reader.releaseLock();
        }
      })();
      const list = await (await operation("mcp-targets")).json();
      const target = list.targets[0].address;
      const read = await (await operation("mcp-read-text", target)).json();
      const request = {
        target,
        expectedRevision: read.revision,
        requestId: crypto.randomUUID(),
        contentBase64: encodeMcpText("\n".repeat(1_048_530) + '{"version":1,"servers":{}}'),
      };
      expect((await operation("mcp-save-text", { ...request, path: "/private" })).status).toBe(400);
      expect((await operation("mcp-save-text", { ...request, contentBase64: "/w==" })).status).toBe(
        400,
      );
      expect((await operation("mcp-save-text", request)).status).toBe(200);
      expect((await operation("mcp-save-text", request)).status).toBe(200);
      expect((await readFile(join(directory, "config/code60/mcp.json"))).length).toBeGreaterThan(
        1_000_000,
      );
      const saved = await (await operation("mcp-read-text", target)).json();
      const secretFree =
        '{"version":1,"servers":{"docs":{"label":"Explicit management only","enabled":false,"type":"stdio","command":"never-run","env":{"TOKEN":{"credentialRef":"synthetic-private-ref"}}}}}';
      expect(
        (
          await operation("mcp-save-text", {
            ...request,
            expectedRevision: saved.revision,
            requestId: crypto.randomUUID(),
            contentBase64: encodeMcpText(secretFree),
          })
        ).status,
      ).toBe(200);
      const snapshot = await (await operation("snapshot-summary")).text();
      expect(snapshot).not.toContain("synthetic-private-ref");
      expect(snapshot).not.toContain("Explicit management only");
      const preview = await (
        await operation("mcp-preview-reset", { target, includeUser: false })
      ).json();
      expect(preview.removedLabels).toEqual(["Explicit management only"]);
      expect(
        (await operation("mcp-reset", { ...preview.request, requestId: crypto.randomUUID() }))
          .status,
      ).toBe(200);
      expect(
        JSON.parse(await readFile(join(directory, "config/code60/mcp.json"), "utf8")).servers,
      ).toEqual({});
      const binary = Buffer.from([0xff, 0xfe]);
      await writeFile(join(directory, "config/code60/mcp.json"), binary);
      const undecodable = await (await operation("mcp-read-text", target)).json();
      expect(undecodable.contentBase64).toBeNull();
      expect(
        (
          await operation("mcp-save-text", {
            ...request,
            expectedRevision: undecodable.revision,
            requestId: crypto.randomUUID(),
          })
        ).status,
      ).toBe(400);
      // Durable replay still returns the accepted outcome, without rewriting a later binary edit.
      expect((await operation("mcp-save-text", request)).status).toBe(200);
      expect(await readFile(join(directory, "config/code60/mcp.json"))).toEqual(binary);
      const binaryReset = await (
        await operation("mcp-preview-reset", { target, includeUser: false })
      ).json();
      expect(binaryReset.malformed, JSON.stringify(binaryReset)).toBe(true);
      const resetBinary = await operation("mcp-reset", {
        ...binaryReset.request,
        requestId: crypto.randomUUID(),
      });
      expect(resetBinary.status, JSON.stringify(await resetBinary.json())).toBe(200);
    } finally {
      events.abort();
      await draining;
    }
  },
  LARGE_FILE_BUDGET_MS,
);

it("uses the trusted host path boundary before provider detection", async () => {
  const refreshPath = vi.fn(async (signal: AbortSignal) => {
    signal.throwIfAborted();
    throw Error("Isolated path boundary");
  });
  const { directory, gateway } = await fixture(undefined, false, undefined, refreshPath);
  await mkdir(join(directory, "config/code60"), { recursive: true });
  await writeFile(
    join(directory, "config/code60/config.json"),
    JSON.stringify({
      agents: { copilot: { command: [join(directory, "never-executable")] } },
    }),
  );
  await gateway.application.providers.beginAgentSetup({ mode: "primary" });
  const session = gateway.application.snapshot().agentSetup?.session;
  if (!session) throw Error("Missing provider setup session");
  await gateway.application.providers.attemptAgentSetup({
    provider: "copilot",
    sessionId: session.id,
  });
  expect(refreshPath).toHaveBeenCalledOnce();
  expect(gateway.application.snapshot().agentSetup?.session?.phase).toBe("failed");
});
// The fixture command is a POSIX script; Windows finds commands by extension instead.
it.runIf(hostPlatform().os !== "win32")(
  "detects providers on the PATH the host refreshed, not the PATH the backend started with",
  async () => {
    let refreshed = "";
    let hostEnv: NodeJS.ProcessEnv = {};
    const refreshPath = vi.fn(async (signal: AbortSignal) => {
      signal.throwIfAborted();
      hostEnv.PATH = [refreshed, hostEnv.PATH].join(delimiter);
    });
    const { directory, gateway, env } = await fixture(undefined, false, undefined, refreshPath);
    hostEnv = env;
    refreshed = join(directory, "late-bin");
    await mkdir(refreshed);
    await writeFile(join(refreshed, "late-copilot"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await mkdir(join(directory, "config/code60"), { recursive: true });
    await writeFile(
      join(directory, "config/code60/config.json"),
      JSON.stringify({ agents: { copilot: { command: ["late-copilot"] } } }),
    );
    await gateway.application.providers.beginAgentSetup({ mode: "primary" });
    const session = gateway.application.snapshot().agentSetup?.session;
    if (!session) throw Error("Missing provider setup session");
    await gateway.application.providers.attemptAgentSetup({
      provider: "copilot",
      sessionId: session.id,
    });
    expect(refreshPath).toHaveBeenCalledOnce();
    // The script fails its handshake, but only after detection found it on the refreshed PATH.
    expect(gateway.application.snapshot().agentSetup?.session?.error).not.toMatch(/not found/);
  },
);
it("restricts explicit ports to valid development asset sessions", async () => {
  await expect(startGateway({ developmentPort: 43160 })).rejects.toThrow(
    "requires development assets",
  );
  for (const port of [0, -1, 1.5, 65536, Number.NaN])
    await expect(
      startGateway({ developmentAssets: "http://127.0.0.1:43161", developmentPort: port }),
    ).rejects.toThrow("between 1 and 65535");
});
it("binds the requested development port while retaining strict origins", async () => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture port");
  await new Promise<void>((resolveClose) => probe.close(() => resolveClose()));
  const { gateway } = await fixture("http://127.0.0.1:43161", undefined, address.port);
  expect(gateway.origin).toBe(`http://127.0.0.1:${address.port}`);
  expect((await fetch(`${gateway.origin}/api/connection`)).status).toBe(200);
  expect(
    (await fetch(`${gateway.origin}/api/connection`, { headers: { Origin: "http://127.0.0.1:1" } }))
      .status,
  ).toBe(403);
});
it("authenticates operations, rejects hostile origins and serves only its asset manifest", async () => {
  const { gateway } = await fixture();
  const request = (path: string, value: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  expect((await fetch(`${gateway.origin}/../../package.json`)).status).toBe(404);
  expect((await fetch(gateway.origin)).headers.get("content-security-policy")).toContain(
    "frame-ancestors 'none'",
  );
  expect(
    (
      await request(
        "/api/pair",
        { code: gateway.proof(), version: __CODE60_VERSION__ },
        { Origin: "https://evil.invalid" },
      )
    ).status,
  ).toBe(403);
  expect((await request("/management/pair", {})).status).toBe(403);
  expect(
    (await request("/api/operation", { id: crypto.randomUUID(), operation: "snapshot" })).status,
  ).toBe(400);
  const session = await (
    await request("/api/pair", { code: gateway.proof(), version: __CODE60_VERSION__ })
  ).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const events = new AbortController();
  await fetch(`${gateway.origin}/api/events`, { headers: auth, signal: events.signal });
  const result = await request(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "snapshot-summary" },
    auth,
  );
  expect(result.status).toBe(200);
  expect((await result.json()).versions.node).toBe(process.versions.node);
  expect(
    (await request("/api/operation", { id: crypto.randomUUID(), operation: "execute-shell" }, auth))
      .status,
  ).toBe(400);
  expect(
    (
      await request(
        "/api/operation",
        { id: crypto.randomUUID(), operation: "snapshot", extra: true },
        auth,
      )
    ).status,
  ).toBe(400);
  events.abort();
});

it("skips pairing by default but requires a same-origin handshake and session for application access", async () => {
  const { gateway } = await fixture();
  const connect = (
    headers: Record<string, string>,
    value: unknown = { version: __CODE60_VERSION__ },
  ) =>
    fetch(`${gateway.origin}/api/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  expect(await (await fetch(`${gateway.origin}/api/connection`)).json()).toEqual({
    version: __CODE60_VERSION__,
    requirePairing: false,
  });
  expect((await connect({})).status).toBe(403);
  expect((await connect({ Origin: "https://untrusted.invalid" })).status).toBe(403);
  expect((await connect({ Origin: gateway.origin, "Sec-Fetch-Site": "cross-site" })).status).toBe(
    403,
  );
  const hostileHost = await new Promise<number | undefined>((resolve, reject) => {
    const request = httpRequest(
      `${gateway.origin}/api/connect`,
      {
        method: "POST",
        headers: {
          Host: "untrusted.invalid",
          Origin: gateway.origin,
          "Content-Type": "application/json",
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      },
    );
    request.on("error", reject);
    request.end(JSON.stringify({ version: __CODE60_VERSION__ }));
  });
  expect(hostileHost).toBe(403);
  // A page from another build is refused with both versions, so the user knows to reload.
  const stale = await connect({ Origin: gateway.origin }, { version: 1 });
  expect(stale.status).toBe(409);
  expect((await stale.json()).error).toBe(
    `This page is from an earlier Code60 version, but the backend runs Code60 ${__CODE60_VERSION__}. Reload the page.`,
  );
  const other = await connect({ Origin: gateway.origin }, { version: "0.0.1" });
  expect(other.status).toBe(409);
  expect((await other.json()).error).toBe(
    `This page is from Code60 0.0.1, but the backend runs Code60 ${__CODE60_VERSION__}. Reload the page.`,
  );
  expect((await connect({ Origin: gateway.origin }, { version: "" })).status).toBe(400);
  expect(
    (await connect({ Origin: gateway.origin }, { version: __CODE60_VERSION__, extra: true }))
      .status,
  ).toBe(400);
  const first = await (await connect({ Origin: gateway.origin })).json();
  expect(first.controlling).toBe(true);
  expect(first.token).toMatch(/^[a-f0-9]{64}$/);
  expect((await (await connect({ Origin: gateway.origin })).json()).controlling).toBe(false);
  expect((await fetch(`${gateway.origin}/api/session`)).status).toBe(400);
  expect(
    (await fetch(`${gateway.origin}/api/session`, { headers: { "X-Code60-Session": first.token } }))
      .status,
  ).toBe(200);
});

it("persists local pairing changes, revokes old sessions and never grants a browser the management setting", async () => {
  const { gateway, env, directory } = await fixture(undefined, false);
  const post = (path: string, value: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  expect(await pairingControl(env)).toEqual({ requirePairing: false });
  expect((await managementRequest(env, "pair")).code).toBeUndefined();
  const first = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  expect((await post("/management/pairing", { requirePairing: false })).status).toBe(403);
  expect(await pairingControl(env, true)).toEqual({ requirePairing: true });
  expect(gateway.requirePairing).toBe(true);
  const settings = JSON.parse(
    await readFile(join(directory, "state/code60/gateway/settings.json"), "utf8"),
  );
  expect(settings).toEqual({ roots: [directory], requirePairing: true });
  expect((await post("/api/connect", { version: __CODE60_VERSION__ })).status).toBe(403);
  expect(
    (await fetch(`${gateway.origin}/api/session`, { headers: { "X-Code60-Session": first.token } }))
      .status,
  ).toBe(400);
  const proof = (await managementRequest(env, "pair")).code;
  expect(proof).toMatch(/^[a-f0-9]{16}$/);
  // A page from another build is refused before its pairing code is spent.
  expect((await post("/api/pair", { version: "0.0.1", code: proof })).status).toBe(409);
  const paired = await (
    await post("/api/pair", { version: __CODE60_VERSION__, code: proof })
  ).json();
  expect(paired.controlling).toBe(true);
  expect((await post("/api/pair", { version: __CODE60_VERSION__, code: proof })).status).toBe(400);
  await pairingControl(env, false);
  expect(
    (
      await fetch(`${gateway.origin}/api/session`, {
        headers: { "X-Code60-Session": paired.token },
      })
    ).status,
  ).toBe(400);
  expect((await post("/api/connect", { version: __CODE60_VERSION__ })).status).toBe(200);
});

it("serves only bounded GIF replay keys on manifested assets and keeps other production queries rejected", async () => {
  const { gateway } = await fixture();
  const plain = await fetch(`${gateway.origin}/icon.gif`);
  const replay = await fetch(`${gateway.origin}/icon.gif?play=_r_2_-1`);
  expect(replay.status).toBe(200);
  expect(replay.headers.get("content-type")).toBe("image/gif");
  expect(Buffer.from(await replay.arrayBuffer())).toEqual(Buffer.from(await plain.arrayBuffer()));
  for (const path of [
    "/icon.gif?play=",
    "/icon.gif?play=x-0",
    "/icon.gif?play=x-1&play=x-2",
    "/icon.gif?play=x-1&token=secret",
    `/icon.gif?play=${"x".repeat(100)}-1`,
    "/icon.gif?play=../path-1",
    "/missing.gif?play=x-1",
    "/index.html?play=x-1",
    "/api/connection?play=x-1",
    "/management/status?play=x-1",
    "/icon.gif?v=1",
  ])
    expect((await fetch(`${gateway.origin}${path}`)).status).toBe(400);
  expect((await fetch(`${gateway.origin}/icon.gif?play=x-1`, { method: "POST" })).status).toBe(400);
});

it("proxies Vite asset query strings only in development and rejects API query strings", async () => {
  const upstream = createServer((request, response) => {
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end(request.url);
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing test server");
    const { gateway } = await fixture(`http://127.0.0.1:${address.port}`);
    const asset = await fetch(`${gateway.origin}/main.tsx?v=fixture`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("/main.tsx?v=fixture");
    // Absolute-form HTTP requests can preserve a pathname beginning with //.
    // It must remain a path on Vite, never become a different upstream host.
    const response = await new Promise<{ status: number | undefined; body: string }>(
      (resolve, reject) => {
        const request = httpRequest(
          gateway.origin,
          { path: `${gateway.origin}//127.0.0.1:1/escape?v=fixture` },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk) => chunks.push(chunk));
            response.on("end", () =>
              resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }),
            );
            response.on("error", reject);
          },
        );
        request.on("error", reject);
        request.setTimeout(5_000, () => request.destroy(new Error("Fixture timeout")));
        request.end();
      },
    );
    expect(response).toEqual({ status: 200, body: "//127.0.0.1:1/escape?v=fixture" });
    for (const origin of ["http://untrusted.invalid:1234", "https://127.0.0.1:1234"]) {
      const invalid = await fixture(origin);
      expect((await fetch(`${invalid.gateway.origin}/main.tsx`)).status).toBe(400);
    }
    expect((await fetch(`${gateway.origin}/api/session?v=fixture`)).status).toBe(400);
    const production = await fixture();
    expect((await fetch(`${production.gateway.origin}/index.html?v=fixture`)).status).toBe(400);
  } finally {
    upstream.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      upstream.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
it("holds one storage owner and remains alive after a client disconnects", async () => {
  const { gateway, env, directory } = await fixture();
  await expect(
    startGateway({ env, roots: [directory], assets: join(directory, "assets") }),
  ).rejects.toThrow();
  const paired = await fetch(`${gateway.origin}/api/pair`, {
    method: "POST",
    headers: { Origin: gateway.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code: gateway.proof(), version: __CODE60_VERSION__ }),
  });
  const session = await paired.json();
  const abort = new AbortController();
  const stream = await fetch(`${gateway.origin}/api/events`, {
    headers: {
      "X-Code60-Session": session.token,
      "X-Code60-Generation": String(session.generation),
      "X-Code60-Client": crypto.randomUUID(),
    },
    signal: abort.signal,
  });
  expect(stream.status).toBe(200);
  abort.abort();
  expect((await fetch(gateway.origin)).status).toBe(200);
});

it("hands pending confirmations to the page taking control, keeps choosers with their page and rejects stale decisions and conflicting request IDs", async () => {
  const { gateway } = await fixture();
  const post = (path: string, value: unknown, auth: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...auth },
      body: JSON.stringify(value),
    });
  const pair = async () => {
    const session = await (
      await post("/api/pair", { code: gateway.proof(), version: __CODE60_VERSION__ })
    ).json();
    return {
      session,
      auth: {
        "X-Code60-Session": session.token,
        "X-Code60-Generation": String(session.generation),
        "X-Code60-Client": crypto.randomUUID(),
      },
    };
  };
  /** Reads an event stream frame by frame until `want` matches one. */
  const frames = (stream: Response) => {
    const reader = stream.body?.getReader();
    let buffer = "";
    const seen: { event: string; value?: { id?: string; kind?: string } }[] = [];
    return {
      reader,
      seen,
      async until(want: (frame: (typeof seen)[number]) => boolean) {
        for (;;) {
          const found = seen.find(want);
          if (found) return found;
          const chunk = await reader?.read();
          if (!chunk || chunk.done) throw new Error("Event stream ended early");
          buffer += new TextDecoder().decode(chunk.value);
          for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (line.startsWith("data: ")) seen.push(JSON.parse(line.slice(6)));
          }
        }
      },
    };
  };
  const first = await pair();
  const firstEvents = frames(
    await fetch(`${gateway.origin}/api/events`, {
      headers: first.auth,
      signal: AbortSignal.timeout(10_000),
    }),
  );
  const pendingConfirmation = post(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "logs-clear", value: { confirm: true } },
    first.auth,
  );
  const confirmation = (
    await firstEvents.until(
      (frame) => frame.event === "interaction" && frame.value?.kind === "confirm",
    )
  ).value;
  const pendingChooser = post(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "codebase-index-add" },
    first.auth,
  );
  const chooser = (
    await firstEvents.until(
      (frame) => frame.event === "interaction" && frame.value?.kind === "pick",
    )
  ).value;
  const second = await pair();
  expect(second.session.controlling).toBe(false);
  const transferred = await (await post("/api/control", {}, second.auth)).json();
  expect(transferred.controlling).toBe(true);
  second.auth["X-Code60-Generation"] = String(transferred.generation);
  // The chooser belonged to the page that lost control, so its operation ends cancelled.
  expect(await (await pendingChooser).json()).toEqual({ added: false });
  await firstEvents.until((frame) => frame.event === "control-lost");
  // The previous page can no longer answer either decision or call operations.
  expect(
    (await post("/api/interaction", { id: confirmation?.id, accepted: true }, first.auth)).status,
  ).toBe(400);
  expect(
    (
      await post(
        "/api/operation",
        { id: crypto.randomUUID(), operation: "snapshot-summary" },
        first.auth,
      )
    ).status,
  ).toBe(400);
  const active = new AbortController();
  const secondEvents = frames(
    await fetch(`${gateway.origin}/api/events`, { headers: second.auth, signal: active.signal }),
  );
  // The new controlling page receives the waiting confirmation, not the chooser.
  await secondEvents.until(
    (frame) => frame.event === "interaction" && frame.value?.id === confirmation?.id,
  );
  expect(
    secondEvents.seen.some(
      (frame) => frame.event === "interaction" && frame.value?.id === chooser?.id,
    ),
  ).toBe(false);
  expect((await post("/api/chooser", { id: chooser?.id }, second.auth)).status).toBe(400);
  expect(
    (await post("/api/interaction", { id: confirmation?.id, accepted: true }, second.auth)).status,
  ).toBe(200);
  // Answering it there completes the operation the previous page started, exactly once.
  expect(await (await pendingConfirmation).json()).toBe(true);
  await secondEvents.until(
    (frame) => frame.event === "interaction-ended" && String(frame.value) === confirmation?.id,
  );
  expect(
    (await post("/api/interaction", { id: confirmation?.id, accepted: true }, second.auth)).status,
  ).toBe(400);
  const operation = { id: crypto.randomUUID(), operation: "snapshot-summary" };
  expect((await post("/api/operation", operation, second.auth)).status).toBe(200);
  expect((await post("/api/operation", operation, second.auth)).status).toBe(200);
  expect(
    (
      await post(
        "/api/operation",
        { ...operation, operation: "logs-clear", value: { confirm: true } },
        second.auth,
      )
    ).status,
  ).toBe(400);
  active.abort();
  await firstEvents.reader?.cancel().catch(() => {});
  await secondEvents.reader?.cancel().catch(() => {});
});

it("cancels a handed-off confirmation when a pairing policy change revokes the sessions", async () => {
  const { gateway, env } = await fixture();
  const post = (path: string, value: unknown, auth: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...auth },
      body: JSON.stringify(value),
    });
  const pair = async () => {
    const session = await (
      await post("/api/pair", { code: gateway.proof(), version: __CODE60_VERSION__ })
    ).json();
    return {
      "X-Code60-Session": session.token,
      "X-Code60-Generation": String(session.generation),
      "X-Code60-Client": crypto.randomUUID(),
    };
  };
  const first = await pair();
  const stream = await fetch(`${gateway.origin}/api/events`, {
    headers: first,
    signal: AbortSignal.timeout(10_000),
  });
  const reader = stream.body?.getReader();
  const pending = post(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "logs-clear", value: { confirm: true } },
    first,
  );
  let received = "";
  while (!received.includes('"event":"interaction"')) {
    const chunk = await reader?.read();
    if (!chunk || chunk.done) throw new Error("Interaction stream ended early");
    received += new TextDecoder().decode(chunk.value);
  }
  // The decision moves to the second session, whose page never attaches before the change.
  expect((await post("/api/control", {}, await pair())).status).toBe(200);
  await pairingControl(env, true);
  expect(await (await pending).json()).toBe(false);
  await reader?.cancel().catch(() => {});
});

it("rechecks revoked authorization after receiving a delayed operation body", async () => {
  const { gateway, env } = await fixture();
  const session = await (
    await fetch(`${gateway.origin}/api/connect`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ version: __CODE60_VERSION__ }),
    })
  ).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const abort = new AbortController();
  await fetch(`${gateway.origin}/api/events`, { headers: auth, signal: abort.signal });
  const payload = JSON.stringify({ id: crypto.randomUUID(), operation: "snapshot-summary" });
  const request = httpRequest(`${gateway.origin}/api/operation`, {
    method: "POST",
    headers: {
      ...auth,
      Origin: gateway.origin,
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      Expect: "100-continue",
    },
  });
  const finished = new Promise<number | undefined>((resolve, reject) => {
    request.once("response", (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.once("error", reject);
  });
  void finished.catch(() => {});
  const ready = once(request, "continue");
  request.setTimeout(5000, () => request.destroy(new Error("Fixture timeout")));
  request.flushHeaders();
  await ready;
  try {
    await pairingControl(env, true);
    request.end(payload);
    expect(await finished).toBe(400);
  } finally {
    abort.abort();
    request.destroy();
  }
});

it("persists an explicit choice matching the default without disconnecting the browser", async () => {
  const { gateway, env, directory } = await fixture();
  const session = await (
    await fetch(`${gateway.origin}/api/connect`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ version: __CODE60_VERSION__ }),
    })
  ).json();
  await pairingControl(env, false);
  expect(
    JSON.parse(await readFile(join(directory, "state/code60/gateway/settings.json"), "utf8")),
  ).toEqual({ requirePairing: false });
  expect(
    (
      await fetch(`${gateway.origin}/api/session`, {
        headers: { "X-Code60-Session": session.token },
      })
    ).status,
  ).toBe(200);
});

it("provides authenticated scoped MCP management without leaking definitions through snapshots or parser errors", async () => {
  const { gateway, directory } = await fixture();
  const post = (path: string, value: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const events = new AbortController();
  try {
    await fetch(`${gateway.origin}/api/events`, { headers: auth, signal: events.signal });
    const rpc = (operation: string, value?: unknown) =>
      post("/api/operation", { id: crypto.randomUUID(), operation, value }, auth);
    const target = (await (await rpc("mcp-targets")).json()).targets[0].address;
    const read = await (await rpc("mcp-read", target)).json();
    const value = {
      target,
      expectedRevision: read.revision,
      requestId: crypto.randomUUID(),
      document: {
        version: 1,
        servers: {
          docs: {
            enabled: false,
            label: "private-label",
            type: "stdio",
            command: "must-never-launch",
            env: { TOKEN: { credentialRef: "private-reference" } },
          },
        },
      },
    };
    const saved = await rpc("mcp-save", value);
    expect(saved.status).toBe(200);
    const result = await saved.json();
    expect(await (await rpc("mcp-save", value)).json()).toEqual(result);
    const captured = {
      target,
      expectedRevision: (await (await rpc("mcp-read", target)).json()).revision,
      serverId: "docs",
    };
    const review = await (
      await rpc("mcp-authentication", { action: "preview", ...captured })
    ).json();
    const credential = {
      action: "credential-write",
      ...captured,
      previewId: review.previewId,
      requestId: crypto.randomUUID(),
      reference: "private-reference",
      secret: "unique-synthetic-gateway-secret",
      storage: "temporary",
    };
    expect((await rpc("mcp-authentication", { ...credential, path: "/private" })).status).toBe(400);
    expect(
      (await rpc("mcp-authentication", { ...credential, action: "credential-read" })).status,
    ).toBe(400);
    const entered = await rpc("mcp-authentication", credential);
    expect(entered.status).toBe(200);
    expect(JSON.stringify(await entered.json())).not.toContain(credential.secret);
    expect((await rpc("mcp-authentication", credential)).status).toBe(200);
    expect((await rpc("mcp-authentication", { ...credential, secret: "different" })).status).toBe(
      400,
    );
    expect(
      await (await rpc("mcp-authentication", { action: "status", ...captured })).json(),
    ).toMatchObject({ status: "authenticated" });
    expect(JSON.stringify(await (await rpc("snapshot-summary")).json())).not.toContain(
      credential.secret,
    );
    expect(
      await (
        await rpc("mcp-authentication", {
          action: "sign-out",
          ...captured,
          requestId: crypto.randomUUID(),
        })
      ).json(),
    ).toMatchObject({ status: "signed-out" });
    const invalid = await rpc("mcp-read", { ...target, path: "/private-value" });
    expect(await invalid.json()).toEqual({ error: "Invalid MCP management request." });
    const snapshot = JSON.stringify(await (await rpc("snapshot-summary")).json());
    expect(snapshot).not.toContain("private-reference");
    expect(snapshot).not.toContain("private-label");
    const raw = await fetch(`${gateway.origin}/api/operation`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...auth },
      body: '{"secret":"never-echo", broken',
    });
    expect(await raw.json()).toEqual({ error: "Invalid JSON request." });
    expect(await readFile(join(directory, "config/code60/mcp.json"), "utf8")).toContain(
      "private-reference",
    );
    expect((await rpc("mcp-save", { ...value, requestId: crypto.randomUUID() })).status).toBe(400);
  } finally {
    events.abort();
  }
});

it("prepares a database only through authenticated payload-free private management", async () => {
  const { gateway, env, directory } = await fixture();
  const saved = (await readPrivateJson(
    join(directory, "state/code60/gateway/connection.json"),
    4096,
  )) as { token: string };
  const call = (headers: Record<string, string>, body?: string) =>
    fetch(`${gateway.origin}/management/prepare-database`, {
      method: "POST",
      headers,
      ...(body ? { body } : {}),
    });
  expect((await call({})).status).toBe(403);
  expect((await call({ "X-Code60-Management": saved.token, Origin: gateway.origin })).status).toBe(
    403,
  );
  expect(
    (
      await call(
        { "X-Code60-Management": saved.token },
        JSON.stringify({ path: "/tmp/untrusted.sqlite" }),
      )
    ).status,
  ).toBe(400);
  expect(await managementRequest(env, "prepare-database")).toEqual({ state: "ready" });
  expect((await managementRequest(env, "status")).database).toEqual({ state: "ready" });
  const path = join(directory, "data/code60/databases/default.sqlite");
  const before = await readFile(path);
  await managementRequest(env, "prepare-database");
  expect(await readFile(path)).toEqual(before);
});
it("answers the shell's attention summary only over the management connection", async () => {
  const { gateway, env } = await fixture();
  const call = (headers: Record<string, string>) =>
    fetch(`${gateway.origin}/management/attention`, { method: "POST", headers });
  expect((await call({})).status).toBe(403);
  const summary = await managementRequest(env, "attention");
  expect(summary).toEqual({
    needsYou: 0,
    unread: expect.any(Number),
    notices: expect.any(Array),
  });
  const notices = summary.notices as { category: string }[];
  expect(notices.every((notice) => notice.category !== "info")).toBe(true);
});
it("ordinary startup initializes the default database once and preserves an existing unsafe default file", async () => {
  const { gateway, env, directory } = await fixture();
  const path = join(directory, "data/code60/databases/default.sqlite");
  expect(gateway.application.snapshot().database).toBe(path);
  expect((await managementRequest(env, "status")).database).toEqual({ state: "ready" });
  const before = await readFile(path);
  await gateway.stop();

  const restarted = await startGateway({
    env,
    assets: join(directory, "assets"),
    roots: [directory],
  });
  const current = owned.at(-1);
  if (!current) throw Error("Missing fixture");
  current.gateway = restarted;
  expect(restarted.application.snapshot().database).toBe(path);
  expect(await readFile(path)).toEqual(before);
  await restarted.stop();

  await rm(join(directory, "state/code60/desktop.json"));
  await writeFile(path, "", { mode: 0o600 });
  const unsafe = await startGateway({
    env,
    assets: join(directory, "assets"),
    roots: [directory],
  });
  current.gateway = unsafe;
  expect(unsafe.application.snapshot().database).toBeNull();
  expect(unsafe.application.snapshot().databaseError).toContain(
    "Could not initialize the default database.",
  );
  expect(await readFile(path, "utf8")).toBe("");
});
it("normal startup preserves an empty selected file and private setup refuses to initialize it", async () => {
  const { gateway, env, directory } = await fixture();
  await gateway.stop();
  const path = join(directory, "empty.sqlite");
  await writeFile(path, "");
  await writeFile(
    join(directory, "state/code60/desktop.json"),
    JSON.stringify({ database: path }),
    { mode: 0o600 },
  );
  const restarted = await startGateway({
    env,
    assets: join(directory, "assets"),
    roots: [directory],
  });
  const current = owned.at(-1);
  if (!current) throw Error("Missing fixture");
  current.gateway = restarted;
  expect(restarted.application.snapshot().database).toBeNull();
  await expect(managementRequest(env, "prepare-database")).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("");
});

it("serves granular read-only health checks through the authenticated browser gateway without mutating state", async () => {
  const { gateway } = await fixture();
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const operation = (name: string, value?: unknown) =>
    post(
      "/api/operation",
      { id: crypto.randomUUID(), operation: name, ...(value === undefined ? {} : { value }) },
      auth,
    );
  const events = new AbortController();
  let draining: Promise<void> | undefined;
  try {
    const stream = await fetch(`${gateway.origin}/api/events`, {
      headers: auth,
      signal: events.signal,
    });
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("Missing browser event stream");
    draining = (async () => {
      try {
        while (!(await reader.read()).done) {
          /* drain SSE frames */
        }
      } catch {
        /* expected on abort */
      } finally {
        reader.releaseLock();
      }
    })();

    const snapResp = await operation("health-check", { action: "snapshot" });
    expect(snapResp.status).toBe(200);
    const initial = await snapResp.json();
    expect(initial.environment.code60Version).toBe(__CODE60_VERSION__);

    const runResp = await operation("health-check", {
      action: "run",
      scope: { kind: "all", includeActive: false },
    });
    expect(runResp.status).toBe(200);
    const passive = await runResp.json();
    const byId = new Map(
      (passive.checks as Array<{ id: string; status: string }>).map((c) => [c.id, c]),
    );
    expect(byId.get("backend-connection")?.status).toBe("healthy");
    expect(byId.get("scheduler-status")?.status).toBe("healthy");
    expect(byId.get("providers-authenticated")?.status).toBe("not_checked");

    const diskResp = await operation("health-check", {
      action: "run",
      scope: { kind: "check", checkId: "disk-space", targetId: "state" },
    });
    expect(diskResp.status).toBe(200);

    const cancelResp = await operation("health-check", { action: "cancel" });
    expect(cancelResp.status).toBe(200);

    const invalidResp = await operation("health-check", {
      action: "run",
      scope: { kind: "check", checkId: "disk-space", targetId: "../bad" },
    });
    expect(invalidResp.status).toBe(400);
  } finally {
    events.abort();
    await draining;
  }
});

it("surfaces failed scheduled executions in health checks and alerts without bricking the scheduler", async () => {
  const { execFileSync } = await import("node:child_process");
  const { createHash } = await import("node:crypto");
  const { stat } = await import("node:fs/promises");
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-gateway-sched-")));
  const assets = join(directory, "assets");
  const repo = join(directory, "repo");
  await mkdir(assets);
  await mkdir(repo);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  await writeFile(
    join(assets, "icon.gif"),
    Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"),
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: repo });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
  };
  await mkdir(join(env.XDG_CONFIG_HOME, "code60"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(env.XDG_CONFIG_HOME, "code60", "config.json"),
    JSON.stringify({ agents: { fixture: { command: ["fake-provider"] } } }),
    { mode: 0o600 },
  );
  const repoStat = await stat(repo, { bigint: true });
  const automationId = crypto.randomUUID();
  const providerHash = createHash("sha256")
    .update(JSON.stringify(["fake-provider"]))
    .digest("hex");
  const now = new Date().toISOString();
  await mkdir(join(env.XDG_STATE_HOME, "code60", "automations"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(env.XDG_STATE_HOME, "code60", "automations", "state.json"),
    JSON.stringify({
      format: 2,
      revision: 1,
      sequence: 0,
      pausedAll: false,
      block: null,
      automations: [
        {
          id: automationId,
          revision: 1,
          createdAt: now,
          updatedAt: now,
          name: "Deleted Repo Check",
          enabled: false,
          nextRunAt: null,
          trigger: {
            type: "schedule",
            schedule: { type: "interval", everyMinutes: 5, anchor: "2026-01-01T00:00:00.000Z" },
          },
          action: {
            type: "prompt",
            prompt: "Check repo",
            agent: "fixture",
            providerHash,
            repository: { path: repo, dev: String(repoStat.dev), ino: String(repoStat.ino) },
            baseBranch: "main",
            allow: ["read"],
            turnTimeout: "10s",
          },
        },
      ],
      executions: [],
    }),
    { mode: 0o600 },
  );
  const gateway = await startGateway({ env, assets, roots: [directory] });
  owned.push({ directory, gateway });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const operation = (name: string, value?: unknown) =>
    post(
      "/api/operation",
      { id: crypto.randomUUID(), operation: name, ...(value === undefined ? {} : { value }) },
      auth,
    );
  const events = new AbortController();
  let draining: Promise<void> | undefined;
  try {
    const stream = await fetch(`${gateway.origin}/api/events`, {
      headers: auth,
      signal: events.signal,
    });
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("Missing browser event stream");
    draining = (async () => {
      try {
        while (!(await reader.read()).done) {
          /* drain */
        }
      } catch {
        /* expected on abort */
      } finally {
        reader.releaseLock();
      }
    })();

    // Delete the repo so runNow fails with repository_missing (must NOT brick scheduler).
    await rm(repo, { recursive: true, force: true });
    const runResp = await operation("automation", { action: "runNow", id: automationId });
    expect(runResp.status).toBe(200);

    // The failed run raises its alert; the page's history and status routes went with it.
    await vi.waitFor(async () => {
      const alertsResp = await (await operation("alerts", { action: "list" })).json();
      expect(
        (alertsResp.alerts as Array<{ source: string; title: string }>).some(
          (item) => item.source === "automation" && item.title.includes("Deleted Repo Check"),
        ),
      ).toBe(true);
    });

    const schedStatus = await (
      await operation("automation", { action: "scheduler", control: "status" })
    ).json();
    expect(schedStatus.service.block).toBeNull();

    const healthResp = await (
      await operation("health-check", {
        action: "run",
        scope: { kind: "check", checkId: "scheduler-health" },
      })
    ).json();
    const schedHealth = (
      healthResp.checks as Array<{ id: string; status: string; summary: string }>
    ).find((c) => c.id === "scheduler-health");
    expect(schedHealth?.status).toBe("warning");
    expect(schedHealth?.summary).toContain("1 recent failed/interrupted execution");

    await vi.waitFor(async () => {
      const alertsResp = await (await operation("alerts", { action: "list" })).json();
      expect(
        (alertsResp.alerts as Array<{ source: string; title: string }>).some(
          (item) => item.source === "automation" && item.title.includes("Deleted Repo Check"),
        ),
      ).toBe(true);
    });
  } finally {
    events.abort();
    await draining;
  }
});

it("handles SSE control takeover without ERR_STREAM_WRITE_AFTER_END", async () => {
  const { gateway } = await fixture();
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const first = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const second = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const firstAuth = {
    "X-Code60-Session": first.token,
    "X-Code60-Generation": String(first.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const firstEvents = new AbortController();
  const secondEvents = new AbortController();
  try {
    const stream1 = await fetch(`${gateway.origin}/api/events`, {
      headers: firstAuth,
      signal: firstEvents.signal,
    });
    expect(stream1.status).toBe(200);
    const taken = await (
      await post("/api/control", {}, { "X-Code60-Session": second.token })
    ).json();
    expect(taken.controlling).toBe(true);
    const secondAuth = {
      "X-Code60-Session": taken.token,
      "X-Code60-Generation": String(taken.generation),
      "X-Code60-Client": crypto.randomUUID(),
    };
    const stream2 = await fetch(`${gateway.origin}/api/events`, {
      headers: secondAuth,
      signal: secondEvents.signal,
    });
    expect(stream2.status).toBe(200);
    const op = await post(
      "/api/operation",
      { id: crypto.randomUUID(), operation: "snapshot-summary" },
      secondAuth,
    );
    expect(op.status).toBe(200);
  } finally {
    firstEvents.abort();
    secondEvents.abort();
  }
});

it("removes connection.json when startGateway fails after writing metadata and recovers cleanly", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-gateway-fail-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
  };
  const failingPublisher = {
    address: async () => null,
    publish: async () => "127.0.0.1",
    withdraw: async () => {},
    onLost: () => {
      throw new Error("Native LAN forwarder unavailable");
    },
    close: async () => {},
  };
  try {
    await expect(
      startGateway({ env, assets, roots: [directory], lanPublisher: failingPublisher }),
    ).rejects.toThrow("Native LAN forwarder unavailable");
    const gatewayDir = await readdir(join(directory, "state/code60/gateway"));
    expect(gatewayDir).not.toContain("connection.json");
    // Post-recovery liveness: a follow-up startup succeeds cleanly with no stale connection metadata.
    const recovered = await startGateway({ env, assets, roots: [directory] });
    owned.push({ directory, gateway: recovered });
    expect((await fetch(`${recovered.origin}/api/connection`)).status).toBe(200);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
});

it("detaches sessions in the SSE reconnect window on pairing change and excludes sensitive operations from receipts", async () => {
  const { gateway, env } = await fixture();
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };

  // Attach SSE stream so the session has an active owner & client, then exercise receipts.
  const sse = new AbortController();
  const streamResp = await fetch(`${gateway.origin}/api/events`, {
    headers: auth,
    signal: sse.signal,
  });
  expect(streamResp.status).toBe(200);
  const reader = streamResp.body!.getReader();
  await reader.read();

  // Verify web-server-code is NOT cached in receipts even when the same operation ID is reused.
  const enableResp = await post(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "web-server-enabled", value: { enabled: true } },
    auth,
  );
  if (enableResp.status === 200) {
    const reusedId = crypto.randomUUID();
    const firstCode = await (
      await post("/api/operation", { id: reusedId, operation: "web-server-code" }, auth)
    ).json();
    const secondCode = await (
      await post("/api/operation", { id: reusedId, operation: "web-server-code" }, auth)
    ).json();
    if (firstCode.code && secondCode.code) expect(secondCode.code).not.toBe(firstCode.code);
  }

  // Drop the SSE connection so streams.has(session) is false while owners/clients still hold the session
  // during the 1500 ms reconnect grace window.
  sse.abort();
  await reader.cancel().catch(() => {});

  // Immediately toggle pairing policy during the 1500 ms reconnect grace window.
  const toggled = await managementRequest(env, "pairing", { requirePairing: true });
  expect(toggled).toEqual({ requirePairing: true });

  // The revoked session must no longer be accepted for operations or SSE attachment.
  const afterOp = await post(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "snapshot-summary" },
    auth,
  );
  expect(afterOp.status).toBe(400);
  const afterEvents = await fetch(`${gateway.origin}/api/events`, { headers: auth });
  expect(afterEvents.status).toBe(400);
});

it("hot-reloads workspace roots over /management/roots with 0600 settings without revoking active browser sessions", async () => {
  const { open } = await import("node:fs/promises");
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-gateway-roots-")));
  const assets = join(directory, "assets");
  const extraRoot = join(directory, "extra-root");
  await mkdir(assets);
  await mkdir(join(extraRoot, "service-x"), { recursive: true });
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
  };
  const gateway = await startGateway({ env, assets });
  owned.push({ directory, gateway });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const sse = new AbortController();
  const streamResp = await fetch(`${gateway.origin}/api/events`, {
    headers: auth,
    signal: sse.signal,
  });
  expect(streamResp.status).toBe(200);
  const reader = streamResp.body!.getReader();
  await reader.read();

  try {
    // List current roots (defaults to HOME).
    const listed = await managementRequest(env, "roots", { action: "list" });
    expect(listed).toMatchObject({ roots: [directory], live: true });

    // Add extraRoot live via /management/roots.
    const added = await managementRequest(env, "roots", { action: "add", path: extraRoot });
    expect(added).toMatchObject({ roots: [directory, extraRoot], live: true });

    // Settings file is private 0600 and preserves roots.
    const settingsPath = join(directory, "state/code60/gateway/settings.json");
    const settingsFile = await open(settingsPath, "r");
    try {
      // Windows keeps access in lists, not mode bits: there the host port judges the privacy.
      const settingsStat = await settingsFile.stat();
      if (hostPlatform().permissionModes) expect(settingsStat.mode & 0o777).toBe(0o600);
      else expect(hostPlatform().ownerOnly(settingsPath, settingsStat)).toBe(true);
      expect(JSON.parse(await settingsFile.readFile("utf8"))).toEqual({
        roots: [directory, extraRoot],
      });
    } finally {
      await settingsFile.close();
    }

    // Existing browser session remains valid and undisturbed after live root reload.
    const snapResp = await post(
      "/api/operation",
      { id: crypto.randomUUID(), operation: "snapshot-summary" },
      auth,
    );
    expect(snapResp.status).toBe(200);

    // Removing extraRoot updates live roots cleanly.
    const removed = await managementRequest(env, "roots", { action: "remove", path: extraRoot });
    expect(removed).toMatchObject({ roots: [directory], live: true });
  } finally {
    sse.abort();
    await reader.cancel().catch(() => {});
  }
});

it("sends run-list patches only to an event stream that asks for them", async () => {
  const { gateway } = await fixture();
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const operation = (name: string, value?: unknown) =>
    post(
      "/api/operation",
      { id: crypto.randomUUID(), operation: name, ...(value === undefined ? {} : { value }) },
      auth,
    );
  interface Frame {
    event: string;
    value?: { runs?: unknown[]; runDelta?: { id: string; at: number; from?: number } };
  }
  /** Opens the page's stream and resolves the first frame `wanted` accepts. */
  const listen = async (headers: Record<string, string>) => {
    const abort = new AbortController();
    const stream = await fetch(`${gateway.origin}/api/events`, {
      headers: { ...auth, ...headers },
      signal: abort.signal,
    });
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("Missing browser event stream");
    const decoder = new TextDecoder();
    let text = "";
    return {
      async next(wanted: (frame: Frame) => boolean): Promise<Frame> {
        for (;;) {
          for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
            const line = text.slice(0, end);
            text = text.slice(end + 2);
            if (!line.startsWith("data: ")) continue;
            const frame = JSON.parse(line.slice(6)) as Frame;
            if (wanted(frame)) return frame;
          }
          const chunk = await reader.read();
          if (chunk.done) throw new Error("Browser event stream ended unexpectedly");
          text += decoder.decode(chunk.value, { stream: true });
        }
      },
      async close() {
        abort.abort();
        await reader.read().catch(() => {});
      },
    };
  };
  let visible = false;
  const change = async () => {
    visible = !visible;
    expect((await operation("visibility", { visible, worktrees: false })).status).toBe(200);
  };

  // A client that never asks keeps receiving complete, untagged frames.
  const plain = await listen({});
  try {
    await plain.next((frame) => frame.event === "resync");
    await change();
    const update = await plain.next((frame) => frame.event === "update");
    expect(update.value?.runDelta).toBeUndefined();
    expect(Array.isArray(update.value?.runs)).toBe(true);
  } finally {
    await plain.close();
  }

  const patched = await listen({ "X-Code60-Run-Deltas": "1" });
  try {
    await patched.next((frame) => frame.event === "resync");
    const read = (await (await operation("snapshot-summary")).json()) as NonNullable<
      Frame["value"]
    >;
    expect(read.runDelta).toMatchObject({ order: { runs: [] } });
    expect(read.runDelta).not.toHaveProperty("from");
    const base = read.runDelta as { id: string; at: number };
    await change();
    // A frame published before the read is behind it; the next one builds on the read.
    const update = await patched.next(
      (frame) => frame.event === "update" && (frame.value?.runDelta?.at ?? 0) > base.at,
    );
    expect(update.value?.runDelta).toMatchObject({ id: base.id, changed: [], order: {} });
    expect(update.value?.runDelta?.from).toBeLessThanOrEqual(base.at);
    expect(update.value?.runs).toEqual([]);
  } finally {
    await patched.close();
  }
});

/** Waits past the gateway's 1.5 s reconnect grace window before a closed page is detached. */
const DETACH_CONDITION_WAIT_MS = 6_000;
/** Starting a gateway, opening its stream and waiting out the grace window. */
const DETACH_TEST_BUDGET_MS = 20_000;
it(
  "detaches a page whose event stream the gateway closes itself",
  async () => {
    const { ServerResponse } = await import("node:http");
    const { gateway } = await fixture();
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${gateway.origin}${path}`, {
        method: "POST",
        headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
    const auth = {
      "X-Code60-Session": session.token,
      "X-Code60-Generation": String(session.generation),
      "X-Code60-Client": crypto.randomUUID(),
    };
    const streams: InstanceType<typeof ServerResponse>[] = [];
    const writeHead = ServerResponse.prototype.writeHead;
    const spy = vi.spyOn(ServerResponse.prototype, "writeHead").mockImplementation(function (
      this: InstanceType<typeof ServerResponse>,
      ...args: unknown[]
    ) {
      const headers = args.find((arg) => typeof arg === "object" && arg !== null);
      if (JSON.stringify(headers ?? {}).includes("text/event-stream")) streams.push(this);
      return Reflect.apply(writeHead, this, args);
    });
    const sse = new AbortController();
    try {
      const stream = await fetch(`${gateway.origin}/api/events`, {
        headers: auth,
        signal: sse.signal,
      });
      expect(stream.status).toBe(200);
      const reader = stream.body?.getReader();
      if (!reader) throw new Error("The event stream has no body.");
      await reader.read();
      const operation = () =>
        post("/api/operation", { id: crypto.randomUUID(), operation: "snapshot-summary" }, auth);
      expect((await operation()).status).toBe(200);
      expect(streams).toHaveLength(1);
      // A write error makes the gateway close the stream itself, as expiry and backpressure do.
      streams[0]?.emit("error", new Error("write failed"));
      await reader.read().catch(() => {});
      // The page must lose its authority after the reconnect grace window, as on a client drop.
      await vi.waitFor(async () => expect((await operation()).status).not.toBe(200), {
        timeout: DETACH_CONDITION_WAIT_MS,
        interval: 250,
      });
    } finally {
      spy.mockRestore();
      sse.abort();
    }
  },
  DETACH_TEST_BUDGET_MS,
);
