import { afterEach, expect, it, vi } from "vitest";
import { keyFromQR, startKeyCamera } from "./access-key-qr.js";

const decode = vi.hoisted(() => vi.fn());
vi.mock("jsqr", () => ({ default: { default: decode } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  decode.mockReset();
});

it("accepts only a complete Desktop key QR, never a link or a bare token", () => {
  const key = "a1".repeat(16);
  expect(keyFromQR(`Code60 access key ${key}`)).toBe(key);
  for (const value of [
    key,
    "https://example.org",
    `Code60 access key ${key}!`,
    `Code60 access key ${key.slice(1)}`,
    `Code60 access key ${"z".repeat(32)}`,
  ])
    expect(keyFromQR(value)).toBeNull();
});

function camera() {
  vi.useFakeTimers();
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const context = { drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray() }) };
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { createElement: () => ({ getContext: () => context }) }),
  );
  vi.stubGlobal("window", new EventTarget());
  const handlers = { onKey: vi.fn(), onCancel: vi.fn(), setHint: vi.fn() };
  const video = {
    play: vi.fn(async () => {}),
    readyState: 3,
    videoWidth: 1280,
    videoHeight: 720,
  } as unknown as HTMLVideoElement;
  return { handlers, stop, video, getUserMedia, start: () => startKeyCamera(video, handlers) };
}

it("keeps scanning after a different QR and releases the camera before returning the key", async () => {
  const { handlers, stop, video, start } = camera();
  const key = "1".repeat(32);
  decode
    .mockReturnValueOnce({ data: "https://example.org" })
    .mockReturnValueOnce({ data: `Code60 access key ${key}` });
  const cleanup = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(handlers.setHint).toHaveBeenLastCalledWith(expect.stringContaining("Show key QR"));
  expect(handlers.onKey).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(stop).toHaveBeenCalledBefore(handlers.onKey);
  expect(handlers.onKey).toHaveBeenCalledWith(key);
  expect(video.srcObject).toBeNull();
  cleanup();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("expires an idle scan after one minute", async () => {
  const { handlers, stop, start } = camera();
  const cleanup = start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(handlers.onCancel).toHaveBeenCalledWith(expect.stringContaining("timed out"));
  expect(stop).toHaveBeenCalledTimes(1);
  cleanup();
});

it("discards late permission after the phone switches away", async () => {
  const { handlers, stop, start, video } = camera();
  const cleanup = start();
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(video.play).not.toHaveBeenCalled();
  expect(handlers.onCancel).toHaveBeenCalledTimes(1);
  cleanup();
});

it("offers manual entry if permission fails", async () => {
  const { handlers, start, getUserMedia } = camera();
  getUserMedia.mockRejectedValueOnce(Error("Denied"));
  const cleanup = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(handlers.onCancel).toHaveBeenCalledWith(expect.stringContaining("enter the key"));
  expect(handlers.onKey).not.toHaveBeenCalled();
  cleanup();
});
