import { expect, it, vi } from "vitest";
import { workstreamChecks } from "./workstream-checks.js";

const settled = () => new Promise((resolve) => setImmediate(resolve));

it("looks one at a time until stopped, also after a failed look", async () => {
  const due: (() => void)[] = [];
  const timers = {
    setTimeout: ((run: () => void) => due.push(run)) as never as typeof setTimeout,
    clearTimeout: (() => due.splice(0)) as never as typeof clearTimeout,
  };
  const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const checkWorkstreams = vi.fn(async () => {});
  checkWorkstreams.mockRejectedValueOnce(new Error("no disk"));
  const checks = workstreamChecks({ checkWorkstreams }, timers);
  checks.start();
  checks.start();
  await settled();
  expect(checkWorkstreams).toHaveBeenCalledTimes(1);
  expect(warned).toHaveBeenCalledOnce();
  due.pop()?.();
  await settled();
  expect(checkWorkstreams).toHaveBeenCalledTimes(2);
  // A look that is still running when Code60 stops says nothing about the closed database.
  let fail = (_error: Error) => {};
  checkWorkstreams.mockImplementationOnce(() => new Promise((_done, reject) => (fail = reject)));
  due.pop()?.();
  checks.stop();
  fail(new Error("closed"));
  await settled();
  expect(due).toEqual([]);
  expect(warned).toHaveBeenCalledOnce();
  checks.start();
  await settled();
  expect(due).toHaveLength(1);
  warned.mockRestore();
});
