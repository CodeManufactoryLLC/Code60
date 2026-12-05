import { expect, it } from "vitest";
import { parseRelayHistoryRead, parseRelayMessageRead } from "./relay.js";

it("accepts only opaque Relay message source identities, never paths or byte offsets", () => {
  const request = { conversationId: crypto.randomUUID(), source: crypto.randomUUID() };
  expect(parseRelayMessageRead(request)).toEqual(request);
  expect(parseRelayMessageRead({ ...request, cursor: crypto.randomUUID() })).toHaveProperty(
    "cursor",
  );
  for (const invalid of [
    {},
    { ...request, source: "/private/history.frames" },
    { ...request, cursor: 123 },
    { ...request, position: 123 },
    { ...request, path: "/private/history.frames" },
  ])
    expect(() => parseRelayMessageRead(invalid)).toThrow("Invalid Relay source");
});

it("accepts only opaque Relay history cursors, never byte offsets or paths", () => {
  const request = { conversationId: crypto.randomUUID(), before: null };
  expect(parseRelayHistoryRead(request)).toEqual(request);
  expect(parseRelayHistoryRead({ ...request, before: crypto.randomUUID() })).toHaveProperty(
    "before",
  );
  for (const invalid of [
    {},
    { conversationId: request.conversationId },
    { ...request, before: 1024 },
    { ...request, before: "/private/history.frames" },
    { ...request, limit: 500 },
  ])
    expect(() => parseRelayHistoryRead(invalid)).toThrow("Invalid Relay history");
});
