import { afterEach, describe, expect, it, vi } from "vitest";
import { lanDeviceForgottenMessage } from "../bridge/index.js";
import {
  backendConnectionMessage,
  browserRequest,
  connectionPolicy,
  createBrowserClient,
  isConnectionLoss,
  normalizePairingInput,
  notRunMessage,
  pairBrowser,
  reconciledOperationRequest,
  resumeLanDevice,
  resumeServerDevice,
  validatePairingCode,
} from "./browser-client.js";
import { UnknownOutcomeError } from "./error-message.js";
import { PAGE_VERSION } from "./page-version.js";
import { readOnlyMessage } from "./read-only-window.js";

describe("browser pairing code normalization and inline validation", () => {
  it("normalizes pasted LAN codes with spaces or dashes without truncating digits", () => {
    expect(normalizePairingInput(" 123 456 ", true)).toBe("123-456");
    expect(normalizePairingInput("123456", true)).toBe("123-456");
    expect(normalizePairingInput("123 - 456", true)).toBe("123-456");
    expect(validatePairingCode(" 123 456 ", true, true)).toBeNull();
  });

  it("validates invalid characters and incomplete LAN or local codes inline", () => {
    expect(validatePairingCode("123-45x", true, false)).toContain("6-digit");
    expect(validatePairingCode("123-45", true, false)).toBeNull();
    expect(validatePairingCode("123-45", true, true)).toContain("all 6 digits");
    expect(validatePairingCode("123-4567", true, false)).toContain("all 6 digits");
    expect(normalizePairingInput("  AABBccdd00112233  ", false)).toBe("aabbccdd00112233");
    expect(validatePairingCode("aabbccdd00112233", false, true)).toBeNull();
    expect(validatePairingCode("zzzz", false, false)).toContain("hexadecimal");
    expect(validatePairingCode("aabb", false, true)).toContain("16-character");
  });
});

describe("browserRequest failures", () => {
  it("reports an unreachable backend without the browser's own text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      backendConnectionMessage,
    );
    expect(isConnectionLoss(backendConnectionMessage)).toBe(true);
    expect(isConnectionLoss("Backend is stopping.")).toBe(true);
    expect(isConnectionLoss("Could not save job.")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("keeps the backend's message, falls back without one, and accepts a null result", async () => {
    const reply = (body: string, status: number) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(body, { status })),
      );
    reply(JSON.stringify({ error: "Connect to a database first." }), 400);
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      "Connect to a database first.",
    );
    reply("<html>proxy</html>", 502);
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow("Action failed.");
    reply("<html>proxy</html>", 200);
    await expect(browserRequest("/api/operation", null, {})).rejects.toThrow(
      backendConnectionMessage,
    );
    reply("null", 200);
    await expect(browserRequest("/api/operation", null, {})).resolves.toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("reconciled chat actions", () => {
  const request = { type: "cancel", id: "run" } as const;
  const wait = async () => {};
  /** Each call answers in turn: a body to reply with, or null for an unreachable backend. */
  const replies = (...bodies: (unknown | null)[]) => {
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => {
      const body = bodies.shift();
      if (body === null || body === undefined) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("returns the original result when only the reply was lost, by the same request ID", async () => {
    const fetch = replies(null, null, { status: "done", result: { type: "queue-edited" } });
    await expect(
      reconciledOperationRequest(null, "orchestration-chat", request, wait),
    ).resolves.toEqual({ type: "queue-edited" });
    const [sent, lookup] = fetch.mock.calls.map(([path, init]) => ({
      path,
      body: JSON.parse(String(init?.body)) as { id: string },
    }));
    expect(sent?.path).toBe("/api/operation");
    expect(lookup).toEqual({ path: "/api/operation-receipt", body: { id: sent?.body.id } });
  });

  it("reports a confirmed refusal or a request that never ran as ordinary failures", async () => {
    replies(null, { status: "failed", error: "Queued message not found." });
    await expect(
      reconciledOperationRequest(null, "orchestration-chat", request, wait),
    ).rejects.toThrow("Queued message not found.");
    replies(null, { status: "busy" }, { status: "missing" });
    const missing = reconciledOperationRequest(null, "orchestration-chat", request, wait);
    await expect(missing).rejects.toThrow(notRunMessage);
    await expect(missing).rejects.not.toBeInstanceOf(UnknownOutcomeError);
  });

  it("reports an unknown outcome when the backend cannot be asked", async () => {
    replies(null, null, null, null, null, null, null);
    await expect(
      reconciledOperationRequest(null, "orchestration-chat", request, wait),
    ).rejects.toBeInstanceOf(UnknownOutcomeError);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValue(
          new Response(JSON.stringify({ error: "Session ended." }), { status: 403 }),
        ),
    );
    await expect(
      reconciledOperationRequest(null, "orchestration-chat", request, wait),
    ).rejects.toBeInstanceOf(UnknownOutcomeError);
  });

  it("passes other failures and results straight through", async () => {
    replies({ type: "rewound" });
    await expect(
      reconciledOperationRequest(null, "orchestration-chat", request, wait),
    ).resolves.toEqual({ type: "rewound" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Refused." }), { status: 400 })),
    );
    await expect(
      reconciledOperationRequest(null, "orchestration-chat", request, wait),
    ).rejects.toThrow("Refused.");
  });
});

describe("remembered LAN device credential", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const memoryStorage = (initial: Record<string, string> = {}) => {
    const values = new Map(Object.entries(initial));
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
  };
  const credential = "ab".repeat(32);
  const session = { token: "cd".repeat(32), generation: 1, controlling: true, version: "1" };
  const replies = (...bodies: [number, unknown][]) => {
    const calls: { path: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        calls.push({ path, init });
        const [status, body] = bodies.shift() ?? [500, {}];
        return new Response(JSON.stringify(body), { status });
      }),
    );
    return calls;
  };

  it("keeps the credential from a LAN pairing in persistent storage, not in the session", async () => {
    const storage = memoryStorage();
    replies([200, { ...session, device: credential }]);
    const paired = await pairBrowser("123456", storage);
    expect(paired).toEqual(session);
    expect(storage.values.get("code60.lanDevice.v1")).toBe(credential);
    // A local pairing has no credential, so nothing is stored.
    const local = memoryStorage();
    replies([200, session]);
    expect(await pairBrowser("aabbccdd00112233", local)).toEqual(session);
    expect(local.values.size).toBe(0);
  });

  it("connects a new tab with the credential in the request body only", async () => {
    const storage = memoryStorage({ "code60.lanDevice.v1": credential });
    const calls = replies([200, session]);
    expect(await resumeLanDevice(storage)).toEqual(session);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("/api/device");
    expect(calls[0]?.path).not.toContain(credential);
    expect(calls[0]?.init.credentials).toBe("omit");
    expect(JSON.stringify(calls[0]?.init.headers)).not.toContain(credential);
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ device: credential });
    // Without a remembered device nothing is sent.
    const none = replies();
    expect(await resumeLanDevice(memoryStorage())).toBeNull();
    expect(none).toHaveLength(0);
  });

  it("drops a forgotten or malformed credential but keeps it through other failures", async () => {
    const forgotten = memoryStorage({ "code60.lanDevice.v1": credential });
    replies([403, { error: lanDeviceForgottenMessage }]);
    expect(await resumeLanDevice(forgotten)).toBeNull();
    expect(forgotten.values.size).toBe(0);

    const limited = memoryStorage({ "code60.lanDevice.v1": credential });
    replies([429, { error: "Too many pairing attempts. Wait one minute." }]);
    await expect(resumeLanDevice(limited)).rejects.toThrow("Too many pairing attempts");
    expect(limited.values.get("code60.lanDevice.v1")).toBe(credential);

    const malformed = memoryStorage({ "code60.lanDevice.v1": "not-a-credential" });
    const calls = replies();
    expect(await resumeLanDevice(malformed)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(malformed.values.size).toBe(0);
  });
});

describe("a window another window took control from", () => {
  it("stops its event stream and refuses calls without reaching the backend", async () => {
    const requests: { path: string; signal?: AbortSignal | null }[] = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        requests.push({ path, signal: init?.signal ?? null });
        if (path === "/api/events")
          // The stream stays open until the client aborts it.
          return new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
          );
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const frames: string[] = [];
    const client = createBrowserClient(
      { token: "a".repeat(64), controlling: true, generation: 1, version: "test" },
      (frame) => frames.push(frame.event),
      async () => false,
    );
    expect(await client.api.snapshot()).toEqual({ ok: true });
    const stream = requests.find((request) => request.path === "/api/events");
    expect(stream?.signal?.aborted).toBe(false);
    client.freeze();
    expect(stream?.signal?.aborted).toBe(true);
    const before = requests.length;
    await expect(client.api.snapshot()).rejects.toThrow(readOnlyMessage);
    await expect(client.api.stopAll()).rejects.toThrow(readOnlyMessage);
    expect(requests).toHaveLength(before);
    // An aborted stream is not a lost connection, so the page is told nothing more.
    await Promise.resolve();
    expect(frames).not.toContain("disconnected");
    vi.unstubAllGlobals();
  });
});

describe("the event stream", () => {
  it("cancels the old reader when a malformed frame ends an attempt", async () => {
    const cancelled = vi.fn();
    vi.stubGlobal("window", {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path === "/api/events")
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                // The connection stays open after the bad frame until the reader cancels it.
                controller.enqueue(new TextEncoder().encode("data: {not json\n\n"));
              },
              cancel: cancelled,
            }),
            { status: 200 },
          );
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const frames: string[] = [];
    const client = createBrowserClient(
      { token: "a".repeat(64), controlling: true, generation: 1, version: "test" },
      (frame) => frames.push(frame.event),
      async () => false,
    );
    try {
      await vi.waitFor(() => expect(frames).toContain("disconnected"));
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
    } finally {
      client.stop();
      vi.unstubAllGlobals();
    }
  });
});

describe("Server browser recovery", () => {
  const session = {
    token: "a".repeat(64),
    controlling: true,
    generation: 1,
    version: "test",
    server: { name: "Server", deviceId: "one", controller: "one" },
  };
  afterEach(() => vi.unstubAllGlobals());
  it("checks for an email challenge after an upgrade failure without sending the card again", async () => {
    vi.stubGlobal("location", { protocol: "https:", hostname: "test.trycloudflare.com" });
    vi.stubGlobal("window", {});
    vi.stubGlobal(
      "WebSocket",
      class extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        constructor() {
          super();
          queueMicrotask(() => {
            this.readyState = 3;
            this.dispatchEvent(new Event("close"));
          });
        }
      },
    );
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ requirePairing: true }))
      .mockResolvedValueOnce({ type: "opaqueredirect", status: 0 });
    vi.stubGlobal("fetch", send);
    const submit = () =>
      browserRequest("/api/operation", session, {
        operation: "orchestration-chat",
        value: { type: "answer-options" },
      });
    await expect(submit()).rejects.toThrow(backendConnectionMessage);
    await expect(submit()).rejects.toThrow("Email verification");
    expect(send.mock.calls).toEqual(
      Array(2).fill([
        "/api/connection",
        {
          mode: "same-origin",
          credentials: "same-origin",
          redirect: "manual",
          cache: "no-store",
        },
      ]),
    );
  });
  it("asks for a fresh edge login without following redirects or repeating a request", async () => {
    vi.stubGlobal("location", { protocol: "https:", hostname: "test.trycloudflare.com" });
    const send = vi
      .fn()
      .mockResolvedValueOnce({ type: "opaqueredirect", status: 0 })
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", send);
    await expect(connectionPolicy()).rejects.toThrow("Email verification");
    await expect(pairBrowser("a".repeat(32), null)).rejects.toThrow("Email verification");
    expect(send).toHaveBeenCalledTimes(2);
    for (const [, options] of send.mock.calls)
      expect(options).toMatchObject({
        redirect: "manual",
        mode: "same-origin",
        credentials: "same-origin",
      });
  });
  it("distinguishes an intermediary refusal from an invalid Desktop key", async () => {
    vi.stubGlobal("location", { protocol: "https:", hostname: "test.trycloudflare.com" });
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response("private diagnostics", { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: "Check the key." }, { status: 400 }))
      .mockRejectedValueOnce(Error("Failed to fetch"));
    vi.stubGlobal("fetch", send);
    await expect(pairBrowser("a".repeat(32), null)).rejects.toThrow(
      /^Could not confirm the Desktop connection .*HTTP 403.*Reload.*Desktop\.$/,
    );
    await expect(pairBrowser("b".repeat(32), null)).rejects.toThrow("Check the key.");
    await expect(connectionPolicy()).rejects.toThrow("Could not reach Desktop");
    expect(send).toHaveBeenCalledTimes(3);
  });
  it("sends the edge login cookie on discovery before Code60 has a session", async () => {
    const policy = {
      version: PAGE_VERSION,
      requirePairing: true,
      pairingMode: "server",
      serverName: "Server",
    };
    const send = vi.fn(async () => Response.json(policy));
    vi.stubGlobal("fetch", send);
    expect(await connectionPolicy()).toEqual(policy);
    expect(send).toHaveBeenCalledWith(
      "/api/connection",
      expect.objectContaining({
        credentials: "same-origin",
        mode: "same-origin",
        redirect: "error",
      }),
    );
  });
  it("uses a same-origin cookie for the Server handshake, without touching LAN credentials", async () => {
    const send = vi.fn(async (_path: string, _init?: RequestInit) => Response.json(session));
    vi.stubGlobal("fetch", send);
    expect(await pairBrowser("aaaa1111bbbb2222", null, true)).toEqual(session);
    expect(await resumeServerDevice()).toEqual(session);
    expect(send.mock.calls.map(([url, options]) => [url, options?.credentials])).toEqual([
      ["/api/pair", "same-origin"],
      ["/api/device", "same-origin"],
    ]);
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({ remember: true });
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).not.toHaveProperty("device");
  });
  it("uses a receipt after an upstream 502 instead of submitting a chat action twice", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (path: string) => {
      sent.push(path);
      if (path === "/api/operation") return new Response("Bad gateway", { status: 502 });
      return Response.json({ status: "done", result: { type: "queue-edited" } });
    });
    await expect(
      reconciledOperationRequest(
        session,
        "orchestration-chat",
        { type: "cancel", id: "run" },
        async () => {},
      ),
    ).resolves.toEqual({ type: "queue-edited" });
    expect(sent).toEqual(["/api/operation", "/api/operation-receipt"]);
  });
  it("refreshes authority when takeover happened during a Server outage", async () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("fetch", async (path: string) =>
      path === "/api/events"
        ? Response.json({ error: "Control changed." }, { status: 400 })
        : Response.json({ ...session, controlling: false, generation: 2 }),
    );
    const frames: string[] = [];
    const client = createBrowserClient(
      { ...session },
      (frame) => frames.push(frame.event),
      async () => false,
    );
    try {
      await vi.waitFor(() => expect(frames).toEqual(["disconnected", "session-reset"]));
      await expect(client.api.stopAll()).rejects.toThrow("Disconnected");
    } finally {
      client.stop();
    }
  });
  it("blocks actions across clean stream EOF until a fresh summary arrives", async () => {
    vi.stubGlobal("window", new EventTarget());
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const summaries: Array<(response: Response) => void> = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path === "/api/events")
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streams.push(controller);
              controller.enqueue(
                new TextEncoder().encode('data: {"event":"resync","sequence":1}\n\n'),
              );
            },
          }),
        );
      if (JSON.parse(String(init.body)).operation === "snapshot-summary")
        return new Promise<Response>((resolve) => summaries.push(resolve));
      return Response.json({ ok: true });
    });
    const frames: string[] = [];
    const client = createBrowserClient(
      { ...session },
      (frame) => frames.push(frame.event),
      async () => false,
    );
    try {
      for (const index of [0, 1]) {
        await vi.waitFor(() => expect(summaries).toHaveLength(index + 1));
        await expect(client.api.stopAll()).rejects.toThrow("Disconnected");
        summaries[index]?.(Response.json({ revision: index }));
        await vi.waitFor(() => expect(frames.at(-1)).toBe("resync"));
        await expect(client.api.snapshot()).resolves.toEqual({ ok: true });
        streams[index]?.close();
        await vi.waitFor(() => expect(frames.at(-1)).toBe("disconnected"));
      }
      expect(frames).toEqual(["resync", "disconnected", "resync", "disconnected"]);
    } finally {
      client.stop();
    }
  });
});
