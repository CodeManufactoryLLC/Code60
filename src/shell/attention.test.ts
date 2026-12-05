import { describe, expect, it, vi } from "vitest";
import { alertAddress, nextAttention, pollAttention, readAttention } from "./attention.js";
import { trayMenu } from "./menu.js";

const id = (n: number) => `550e8400-e29b-41d4-a716-44665544000${n}`;
const notice = (n: number) => ({
  id: id(n),
  title: `Approval needed: chat ${n}`,
  body: "npm test",
});

describe("attention summary", () => {
  it("reads a well-formed summary and refuses anything else", () => {
    expect(readAttention({ needsYou: 1, unread: 3, notices: [notice(1)] })).toEqual({
      needsYou: 1,
      notices: [notice(1)],
    });
    expect(readAttention({ error: "Unknown management operation." })).toBeNull();
    expect(readAttention({ needsYou: -1, notices: [] })).toBeNull();
    expect(readAttention({ needsYou: 0, notices: [{ id: "not-an-id", title: "x" }] })).toBeNull();
    expect(readAttention({ needsYou: 0, notices: [{ id: id(1), title: "  " }] })).toBeNull();
    const long = readAttention({ needsYou: 0, notices: [{ id: id(1), title: "t".repeat(999) }] });
    expect(long?.notices[0]?.title).toHaveLength(256);
  });

  it("never replays alerts that existed at startup, then shows each new one once", () => {
    const first = nextAttention(null, { needsYou: 1, notices: [notice(1)] }, false);
    expect(first.notification).toBeNull();
    expect(first.badge).toBe(1);
    expect(first.tooltip).toBe("Code60: 1 item needs you");

    const second = nextAttention(
      first.seen,
      { needsYou: 2, notices: [notice(2), notice(1)] },
      false,
    );
    expect(second.notification).toEqual(notice(2));
    expect(second.tooltip).toBe("Code60: 2 items need you");

    const again = nextAttention(
      second.seen,
      { needsYou: 2, notices: [notice(2), notice(1)] },
      false,
    );
    expect(again.notification).toBeNull();
  });

  it("groups several new alerts into one notification that opens the newest", () => {
    const seen = nextAttention(null, { needsYou: 0, notices: [] }, false).seen;
    const view = nextAttention(seen, { needsYou: 2, notices: [notice(3), notice(2)] }, false);
    expect(view.notification).toEqual({ id: id(3), title: "2 new alerts in Code60" });
  });

  it("stays quiet while the window is in front, without showing the alert later", () => {
    const seen = nextAttention(null, { needsYou: 0, notices: [] }, false).seen;
    const front = nextAttention(seen, { needsYou: 1, notices: [notice(1)] }, true);
    expect(front.notification).toBeNull();
    expect(front.badge).toBe(1);
    expect(
      nextAttention(front.seen, { needsYou: 1, notices: [notice(1)] }, false).notification,
    ).toBeNull();
  });

  it("clears the badge and tooltip once nothing needs the user", () => {
    const view = nextAttention(new Set([id(1)]), { needsYou: 0, notices: [] }, false);
    expect(view).toMatchObject({ badge: 0, tooltip: "Code60", notification: null });
  });

  it("links to the alert on the interface's own origin", () => {
    const origin = "http://127.0.0.1:4321";
    expect(alertAddress(`${origin}/?x=1#old`, origin, id(1))).toBe(`${origin}/?x=1#alert=${id(1)}`);
    expect(alertAddress("data:text/html,starting", origin, id(1))).toBe(
      `${origin}/#alert=${id(1)}`,
    );
  });

  it("puts what needs the user at the top of the tray menu only while the backend runs", () => {
    const ready = { kind: "ready", origin: "http://127.0.0.1:1", owned: true } as const;
    const items = trayMenu({
      backend: ready,
      startAtLogin: false,
      requirePairing: false,
      needsYou: 3,
    });
    expect(items[1]).toEqual({
      kind: "action",
      id: "open",
      label: "3 items need you",
      enabled: true,
    });
    expect(
      trayMenu({ backend: ready, startAtLogin: false, requirePairing: false, needsYou: 1 })[1],
    ).toMatchObject({ label: "1 item needs you" });
    for (const model of [
      { backend: ready, needsYou: 0 },
      { backend: { kind: "starting" } as const, needsYou: 2 },
    ])
      expect(
        trayMenu({ ...model, startAtLogin: false, requirePairing: false }).some(
          (item) => "label" in item && item.label.includes("need"),
        ),
      ).toBe(false);
  });

  it("reads on a beat, one read at a time, and survives a failed read", async () => {
    vi.useFakeTimers();
    try {
      let release: () => void = () => {};
      const read = vi
        .fn<() => Promise<void>>()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
        .mockRejectedValueOnce(new Error("Unknown management operation."))
        .mockResolvedValue(undefined);
      const stop = pollAttention(read, 1000);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);
      expect(read).toHaveBeenCalledTimes(1); // the first read is still running
      release();
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);
      expect(read).toHaveBeenCalledTimes(3); // the failed second read did not stop the beat
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
