import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GitReadiness, Snapshot } from "../bridge/index.js";
import { HostHealth, type HostHealthPorts, PROJECT_PROBE_CONCURRENCY } from "./host-health.js";

function health(overrides: Partial<HostHealthPorts> = {}) {
  const ports: HostHealthPorts = {
    summary: () =>
      ({
        knownProjects: ["p1", "p2", "p3", "p4"].map((id, index) => ({
          id,
          instanceId: id,
          path: ["/repo/ready", "/repo/fresh", "/repo/broken", "/repo/odd"][index] as string,
          openedAt: "2026-12-01T00:00:00.000Z",
          loaded: { active: false, chatIds: [], workerIds: [] },
        })),
      }) as unknown as Snapshot,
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

  it("checks a known project that is not loaded, from its stored folder", async () => {
    const { host } = health({
      summary: () =>
        ({
          knownProjects: [
            { id: "p9", instanceId: "p9", path: "/repo/ready", openedAt: "" },
            {
              id: "p8",
              instanceId: "p8",
              path: "/no/such/folder-760",
              openedAt: "",
            },
          ],
        }) as unknown as Snapshot,
    });
    await expect(host.projectGitStatuses()).resolves.toEqual([
      { id: "p9", label: "ready", status: "ready" },
      { id: "p8", label: "folder-760", status: "error" },
    ]);
    await expect(host.projectFolderProblems()).resolves.toContainEqual({
      label: "folder-760",
      problem: "the folder is missing",
    });
  });

  it("probes at most PROJECT_PROBE_CONCURRENCY folders at once, in stored order", async () => {
    const paths = Array.from({ length: 40 }, (_, index) => `/repo/many-${index}`);
    let inFlight = 0;
    let peak = 0;
    const started: string[] = [];
    const { host } = health({
      summary: () =>
        ({
          knownProjects: paths.map((path, index) => ({ id: `m${index}`, path, openedAt: "" })),
        }) as unknown as Snapshot,
      probeGit: async (directory): Promise<GitReadiness> => {
        started.push(directory);
        inFlight++;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        await Promise.resolve();
        inFlight--;
        return { status: "ready", root: directory, message: "" };
      },
    });
    const statuses = await host.projectGitStatuses();
    expect(PROJECT_PROBE_CONCURRENCY).toBe(4);
    expect(peak).toBe(PROJECT_PROBE_CONCURRENCY);
    expect(started).toHaveLength(40);
    expect(statuses.map((status) => status.id)).toEqual(paths.map((_, index) => `m${index}`));
  });

  it("checks the stored projects only, as Projects and Commands list them", async () => {
    const probed: string[] = [];
    const { host } = health({
      summary: () =>
        ({
          knownProjects: [
            { id: "s1", path: "/repo/ready", openedAt: "" },
            {
              id: "u1",
              instanceId: "u1",
              unsaved: true,
              path: "/no/such/unsaved-760",
              openedAt: "",
              loaded: { active: false, chatIds: [], workerIds: [] },
            },
          ],
        }) as unknown as Snapshot,
      probeGit: async (directory): Promise<GitReadiness> => {
        probed.push(directory);
        return { status: "ready", root: directory, message: "" };
      },
    });
    await expect(host.projectGitStatuses()).resolves.toEqual([
      { id: "s1", label: "ready", status: "ready" },
    ]);
    expect(probed).toEqual(["/repo/ready"]);
    const problems = await host.projectFolderProblems();
    expect(problems.map((problem) => problem.label)).not.toContain("unsaved-760");
  });

  it("has no project statuses without known projects", async () => {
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

  it("reports only open projects whose folder is missing or not a folder", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-health-"));
    try {
      const file = join(root, "a-file");
      writeFileSync(file, "x");
      const paths = [root, join(root, "gone"), file];
      const { host } = health({
        summary: () =>
          ({
            knownProjects: paths.map((path, index) => ({
              id: `p${index}`,
              instanceId: `p${index}`,
              path,
              openedAt: "",
              loaded: { active: false, chatIds: [], workerIds: [] },
            })),
          }) as unknown as Snapshot,
      });
      await expect(host.projectFolderProblems()).resolves.toEqual([
        { label: "gone", problem: "the folder is missing" },
        { label: "a-file", problem: "the path is not a folder" },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
