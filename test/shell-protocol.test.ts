import { expect, it } from "vitest";
import { BACKEND_PROTOCOL_VERSION as BACKEND } from "../src/bridge/index.js";
import { BACKEND_PROTOCOL_VERSION } from "../src/shell/protocol.js";

// The shell keeps its own copy of the version so its import closure excludes the browser contract.
it("the desktop shell speaks the backend's management protocol version", () => {
  expect(BACKEND_PROTOCOL_VERSION).toBe(BACKEND);
});
