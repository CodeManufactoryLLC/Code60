import { afterEach, expect, it, vi } from "vitest";
import type { DesktopRequest } from "../bridge/index.js";
import { CODE60_VERSION as version } from "../core/index.js";
import { DesktopApproval } from "./desktop-approval.js";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const approvals = new DesktopApproval();
  const socket = {};
  const start = vi.fn();
  approvals.receive(socket, { action: "request", version }, start);
  const request = start.mock.calls[0]?.[1] as DesktopRequest;
  expect(request.number).toMatch(/^\d{6}$/);
  expect(approvals.status()).toBeUndefined();
  const wait = { version, id: request.id, action: "wait" };
  const response = vi.fn();
  approvals.receive(socket, wait, response);
  expect(approvals.status()).toEqual(request);
  const connect = vi.fn(() => ({ token: "session", generation: 1, controlling: false, version }));
  const allow = () => approvals.decide({ id: request.id, allow: true }, connect);
  return { approvals, socket, wait, response, allow, connect };
}

it("delivers exactly one session on the waiting socket, even if another knows the number and ID", () => {
  const { approvals, socket, wait, response, allow, connect } = setup();
  const other = {};
  const reply = vi.fn();
  approvals.receive(other, wait, reply);
  expect(reply).toHaveBeenCalledWith(410, expect.anything());
  approvals.receive(other, { ...wait, action: "cancel" }, reply);
  expect(reply).toHaveBeenLastCalledWith(410, expect.anything());
  approvals.receive(other, { version, action: "request" }, reply);
  expect(reply).toHaveBeenLastCalledWith(409, expect.anything());
  approvals.receive(socket, wait, reply);
  expect(reply).toHaveBeenLastCalledWith(409, expect.anything());
  approvals.disconnect(other);
  expect(connect).not.toHaveBeenCalled();
  allow();
  expect(response).toHaveBeenCalledWith(200, expect.objectContaining({ token: "session" }));
  expect(allow).toThrow();
  expect(connect).toHaveBeenCalledTimes(1);
  expect(approvals.status()).toBeUndefined();
});

it.each(["cancel", "deny", "disconnect", "shutdown", "timeout"])(
  "invalidates the request on %s",
  (reason) => {
    const { approvals, socket, wait, response, allow, connect } = setup();
    if (reason === "cancel") approvals.receive(socket, { ...wait, action: "cancel" }, vi.fn());
    if (reason === "deny") approvals.decide({ id: wait.id, allow: false }, connect);
    if (reason === "disconnect") approvals.disconnect(socket);
    if (reason === "shutdown") approvals.close();
    if (reason === "timeout") vi.advanceTimersByTime(60000);
    expect(approvals.status()).toBeUndefined();
    approvals.receive(socket, { action: "request", version }, vi.fn());
    expect(allow).toThrow();
    expect(response).not.toHaveBeenCalledWith(200, expect.anything());
    expect(connect).not.toHaveBeenCalled();
    approvals.close();
  },
);

it("bounds approval prompts, checks the build and rejects arbitrary request fields", () => {
  const { approvals, socket } = setup();
  const reply = vi.fn();
  const start = { version, action: "request" };
  approvals.disconnect(socket);
  approvals.receive(socket, { ...start, version: "other" }, reply);
  expect(reply).toHaveBeenLastCalledWith(409, expect.anything());
  expect(() => approvals.receive(socket, { ...start, allow: true }, reply)).toThrow();
  for (let i = 0; i < 4; i++) {
    approvals.receive(socket, start, reply);
    expect(reply).toHaveBeenLastCalledWith(200, expect.anything());
    approvals.disconnect(socket);
  }
  approvals.receive(socket, start, reply);
  expect(reply).toHaveBeenLastCalledWith(429, expect.anything());
  vi.advanceTimersByTime(60001);
  approvals.receive(socket, start, reply);
  expect(reply).toHaveBeenLastCalledWith(200, expect.anything());
  approvals.close();
});
