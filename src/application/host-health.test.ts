import { describe, expect, it, vi } from "vitest";
import type { GitReadiness, Snapshot } from "../bridge/index.js";
import { HostHealth, type HostHealthPorts } from "./host-health.js";

function health(overrides: Partial<HostHealthPorts> = {}) {
  const ports: HostHealthPorts = {
    summary: () =>
      ({
        openProjects: [
          { id: "p1", path: "/repo/ready" },
          { id: "p2", path: "/repo/fresh" },
          { id: "p3", path: "/repo/broken" },
          { id: "p4", path: "/repo/odd" },
        ],
      }) as Snapshot,
    providerCommand: () => undefined,
    savedCommands: () => undefined,
    probeGit: async (directory): Promise<GitReadiness> => {
      if (directory.endsWith("ready")) return { status: "ready", root: directory, message: "" };
      if (directory.endsWith("fresh"))
        return { status: "no_commits", root: directory, message: "" };
      if (directory.endsWith("odd")) return { status: "unavailable" } as unknown as GitReadiness;
      throw new Error("git failed");
    },
    providers: {
      refreshPath: vi.fn(async () => true),
      detectProvider: vi.fn(async () => {}),
      probeProvider: vi.fn(async () => {}),
    },
    ragModelRoot: "/models",
    ...overrides,
  };
  return { host: new HostHealth(ports), ports };
}

describe("HostHealth", () => {
  it("classifies each open project's Git readiness, mapping failures to error", async () => {
    const { host } = health();
    await expect(host.projectGitStatuses()).resolves.toEqual([
      { id: "p1", label: "ready", status: "ready" },
      { id: "p2", label: "fresh", status: "no_commits" },
      { id: "p3", label: "broken", status: "error" },
      { id: "p4", label: "odd", status: "error" },
    ]);
  });

  it("has no project statuses without open projects", async () => {
    const { host } = health({ summary: () => ({}) as Snapshot });
    await expect(host.projectGitStatuses()).resolves.toEqual([]);
  });

  it("delegates provider checks and exposes the model root", async () => {
    const { host, ports } = health();
    const signal = new AbortController().signal;
    await expect(host.refreshPath(signal)).resolves.toBe(true);
    await host.detectProvider("codex", signal);
    await host.probeProvider("codex", signal);
    expect(ports.providers.detectProvider).toHaveBeenCalledWith("codex", signal);
    expect(ports.providers.probeProvider).toHaveBeenCalledWith("codex", signal);
    expect(host.ragModelRoot()).toBe("/models");
  });

  it("describes providers from the current snapshot and configured commands", () => {
    const providerCommand = vi.fn(() => undefined);
    const { host } = health({
      summary: () => ({ agentSetup: { enabled: [] } }) as unknown as Snapshot,
      providerCommand,
    });
    expect(Array.isArray(host.providers())).toBe(true);
  });
});
