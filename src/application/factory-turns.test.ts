import { expect, it, vi } from "vitest";
import type { Orchestrator, RunEvent } from "../core/index.js";
import { FactoryTurns } from "./factory-turns.js";

const runId = "worker";
const at = "2026-12-20T00:00:00Z";
const prompt: RunEvent = { runId, at, type: "prompt", turn: 1, text: "Investigate" };
const agent = () =>
  ({ cancelTurn: vi.fn(), runs: () => [{ id: runId }] }) as unknown as Orchestrator;

it("stops charging during permission waits and resumes only an active spec turn", () => {
  const turns = new FactoryTurns();
  const worker = agent();
  const controller = new AbortController();
  const finish = vi.fn();
  turns.begin = vi.fn(() => ({ signal: controller.signal, finish }));
  const status = (status: "waiting" | "running" | "idle") =>
    turns.observe({ type: "status", status, runId, at }, worker, undefined);
  status("running");
  turns.observe(prompt, worker, undefined);
  expect(turns.begin).not.toHaveBeenCalled();
  turns.observe(prompt, worker, "spec");
  status("running");
  status("waiting");
  status("waiting");
  expect(finish).toHaveBeenCalledTimes(1);
  status("running");
  expect(turns.begin).toHaveBeenCalledTimes(2);
  expect(turns.begin).toHaveBeenLastCalledWith("spec");
  turns.observe({ type: "turnEnd", runId, at, turn: 1, stopReason: "end_turn" }, worker, undefined);
  status("idle");
  status("running");
  expect(finish).toHaveBeenCalledTimes(2);
  expect(turns.begin).toHaveBeenCalledTimes(2);
});

it("cancels a live delegate at exhaustion and refuses a new turn while held", () => {
  const turns = new FactoryTurns();
  const worker = agent();
  const controller = new AbortController();
  const finish = vi.fn();
  turns.begin = () => ({ signal: controller.signal, finish });
  turns.observe(prompt, worker, "spec");
  controller.abort();
  expect(worker.cancelTurn).toHaveBeenCalledWith(runId);
  turns.close(worker);
  expect(finish).toHaveBeenCalledTimes(1);
  turns.begin = () => {
    throw new Error("paused");
  };
  turns.observe(prompt, worker, "spec");
  expect(worker.cancelTurn).toHaveBeenCalledTimes(2);
});
