import { describe, expect, it } from "vitest";
import { createFakeHost } from "../platform/index.js";
import { createProcesses, recordedAgentAlive } from "./processes.js";

describe("leftover ownership checks", () => {
  it("reads process and group state through the host platform", async () => {
    const host = createFakeHost({
      processes: [42],
      groups: [42],
      commandLines: { 42: "node agent" },
    });
    const processes = createProcesses(host);
    expect(processes.isAlive(42)).toBe(true);
    expect(processes.isAlive(43)).toBe(false);
    expect(processes.groupAlive(42)).toBe(true);
    expect(await processes.commandLine(42)).toBe("node agent");
    expect(await processes.commandLine(43)).toBeUndefined();
  });

  it("treats a record without an agent process as not alive", async () => {
    const processes = createProcesses(createFakeHost({ groups: [42] }));
    expect(await recordedAgentAlive(processes, {})).toBe(false);
    expect(await recordedAgentAlive(processes, { agentPid: 42 })).toBe(true);
    expect(await recordedAgentAlive(processes, { agentPid: 43 })).toBe(false);
  });

  it("asks politely first and forces a group that does not stop", () => {
    const host = createFakeHost({ groups: [42], stubbornGroups: [42] });
    const processes = createProcesses(host);
    processes.stopGroup(42, false);
    expect(processes.groupAlive(42)).toBe(true);
    processes.stopGroup(42, true);
    expect(processes.groupAlive(42)).toBe(false);
    expect(host.stops.map((stop) => stop.force)).toEqual([false, true]);
  });

  it("refuses to stop a group that cannot be an agent's", () => {
    const processes = createProcesses(createFakeHost());
    for (const group of [0, 1, -1, 1.5, Number.NaN])
      expect(() => processes.stopGroup(group, true)).toThrow("refusing to signal");
  });
});
