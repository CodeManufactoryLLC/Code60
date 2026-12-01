import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { runtimeProcessExists } from "./index.js";

it("reports whether a process exists without claiming ownership", async () => {
  expect(runtimeProcessExists(process.pid)).toBe(true);
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = child.pid as number;
  await once(child, "exit");
  expect(runtimeProcessExists(pid)).toBe(false);
});

it.each([0, -1, 1.5, 2 ** 31, Number.NaN])("refuses the unsafe process identifier %s", (pid) => {
  expect(() => runtimeProcessExists(pid)).toThrow("ownership is unavailable");
});
