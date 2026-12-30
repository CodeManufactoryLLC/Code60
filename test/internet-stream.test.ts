import { once } from "node:events";
import { expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { internetRequest, internetStream } from "../src/renderer/internet-stream.js";

it("authenticates the secure event stream in the first frame and stops on abort or text", async () => {
  const hub = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  try {
    await once(hub, "listening");
    const address = hub.address();
    if (!address || typeof address === "string") throw Error("No socket address.");
    const local = `ws://127.0.0.1:${address.port}/api/live`;
    vi.stubGlobal("location", { host: "sample.trycloudflare.com" });
    vi.stubGlobal(
      "WebSocket",
      class extends WebSocket {
        constructor(url: string) {
          expect(url).toBe("wss://sample.trycloudflare.com/api/live");
          super(local);
        }
      },
    );
    for (const mode of ["abort", "text", "close"]) {
      const controller = new AbortController();
      const received = new Promise<[WebSocket, string]>((resolve) => {
        hub.once("connection", (peer) =>
          peer.once("message", (frame) => resolve([peer, frame.toString()])),
        );
      });
      const auth = { token: "a".repeat(64), generation: 1, clientId: crypto.randomUUID() };
      const reader = internetStream(
        { ...auth, version: "test", controlling: true },
        controller.signal,
      ).body.getReader();
      const [peer, frame] = await received;
      expect(JSON.parse(frame)).toEqual(auth);
      peer.send(Buffer.from("event: update\n\n"));
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: update\n\n");
      const closed = once(peer, "close");
      if (mode === "abort") controller.abort(Error("cancelled"));
      else if (mode === "text") peer.send("invalid");
      else peer.close();
      await expect(reader.read()).rejects.toThrow(/cancelled|interrupted|disconnected/);
      await closed;
    }
  } finally {
    vi.unstubAllGlobals();
    for (const peer of hub.clients) peer.terminate();
    hub.close();
  }
});

it("pairs and correlates commands on the authenticated page socket without replay on loss", async () => {
  const hub = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  try {
    await once(hub, "listening");
    const address = hub.address();
    if (!address || typeof address === "string") throw Error("Missing socket");
    const accepted = once(hub, "connection");
    const early = new WebSocket(`ws://127.0.0.1:${address.port}/api/live`);
    const opened = once(early, "open");
    const [peer] = (await accepted) as [WebSocket];
    await opened;
    vi.stubGlobal("window", { code60DesktopLink: early });
    let count = 0;
    peer.on("message", (raw) => {
      const frame = JSON.parse(String(raw));
      count++;
      if (frame.path === "/api/connection") return;
      if (frame.path === "/api/pair") {
        peer.send(JSON.stringify([frame.id, 200, { paired: true }]));
        peer.send(JSON.stringify([frame.id - 1, 200, { requirePairing: true }]));
      } else if (frame.path === "/api/control") peer.close();
    });
    const policy = internetRequest("/api/connection", null, undefined);
    const pairing = internetRequest("/api/pair", null, { code: "c".repeat(32) });
    expect(await (await pairing)?.json()).toEqual({ paired: true });
    expect(await (await policy)?.json()).toEqual({ requirePairing: true });
    const session = { version: "test", token: "a".repeat(64), generation: 1, controlling: false };
    const cancel = new AbortController();
    const received = once(peer, "message");
    const pending = internetRequest("/api/session", session, undefined, cancel.signal);
    await received;
    cancel.abort(Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    await expect(internetRequest("/api/control", session, {})).rejects.toThrow("Disconnected");
    expect(count).toBe(4);
  } finally {
    vi.unstubAllGlobals();
    for (const client of hub.clients) client.terminate();
    hub.close();
  }
});
