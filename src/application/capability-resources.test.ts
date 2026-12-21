import { describe, expect, it, vi } from "vitest";
import { buildResources, capabilityResources } from "./capability-resources.js";
import type { ProjectState } from "./host-project-state.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";
import { ProjectHost } from "./project-host.js";

describe("Factory session tools", () => {
  it("discovers tools before project restoration, binds on use and revokes on close", async () => {
    const projects = new ProjectHost<ProjectState>(() => ({}) as ProjectState);
    const project = "/project";
    const submit = vi.fn(() => [{ from: "owner", message: "Check old approvals." }]);
    const expose = vi.fn(async (input: Parameters<McpRuntimePorts["expose"]>[0]) => ({
      descriptor: { name: input.id, command: "adapter", args: [], env: [] },
      revoke: async () => {},
    }));
    const factory = buildResources(
      undefined,
      expose,
      { specTool: vi.fn(), assertBuildScope: vi.fn() },
      projects,
      {
        project,
        specId: "spec",
        workflowId: "run",
        role: "worker",
        submit,
        collaborate: async () => [],
      },
    );
    if (!factory) throw new Error("Expected Factory resources.");
    const resources = await factory({
      runId: "run",
      provider: "test",
      cwd: "checkout",
      controls: { idle: () => true, canRestore: () => true, reconnect: async () => {} },
    });
    const server = expose.mock.calls[0]?.[0];
    if (!server) throw new Error("Expected a Factory server.");
    expect(server.tools.map((t) => t.name)).toEqual([
      "submit_result",
      "code60_collaborate",
      "code60_capability_files",
    ]);
    resources.beginTurn(Date.now() + 60_000);
    const send = () =>
      server.call("submit_result", { summary: "Ready" }, new AbortController().signal);
    expect(await send()).toMatchObject({ isError: true });
    const owner = projects.open(project);
    owner.state.workspace = { dir: project } as ProjectState["workspace"];
    const receipt = await send();
    expect(receipt).toMatchObject({ isError: false });
    expect(JSON.stringify(receipt)).toContain("Check old approvals.");
    projects.remove(owner);
    projects.open(project).state.workspace = owner.state.workspace;
    expect(await send()).toMatchObject({ isError: true });
    expect(submit).toHaveBeenCalledOnce();
    await resources.close();
  });

  it.each(["worker", "verifier"])(
    "scopes %s submissions to active turns in the assigned build",
    async (role) => {
      const submit = vi.fn();
      const collaborate = vi.fn(async () => ({ id: "id", status: "sent" }));
      const build = {
        collaborate,
        role,
        project: "project",
        workflowId: "run",
        specId: "spec",
        submit,
      };
      const assertBuildScope = vi.fn();
      const specTool = vi.fn(async (..._args: unknown[]) => ({ entries: [] }));
      const revoke = vi.fn(async () => {});
      let server!: Parameters<McpRuntimePorts["expose"]>[0];
      const factory = capabilityResources(
        async (input) => {
          server = input;
          return { descriptor: { name: input.id, command: "adapter", args: [], env: [] }, revoke };
        },
        { specTool, assertBuildScope },
        build,
        1,
        () => {},
      );
      const resources = await factory({
        runId: "run",
        provider: "test",
        cwd: "checkout",
        controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
      });
      const worker = role === "worker";
      const own = worker ? "submit_result" : "submit_verdict";
      const other = worker ? "submit_verdict" : "submit_result";
      const args = worker
        ? { summary: "Done." }
        : {
            decision: "accept",
            reason: "Verified.",
            findings: [
              { severity: "low", issue: "Spacing", reason: "Cosmetic", introducedThisRound: false },
            ],
          };
      if (!worker)
        expect(server.tools[0]?.inputSchema).toMatchObject({
          properties: {
            findings: {
              items: {
                required: ["issue", "severity", "reason"],
                properties: { introducedThisRound: { type: "boolean" } },
              },
            },
          },
        });
      const files = "code60_capability_files";
      const call = (name: string, signal = new AbortController().signal) =>
        server.call(name, args, signal);
      expect(server.tools.map((t) => t.name)).toEqual([own, "code60_collaborate", files]);
      expect(await call(own)).toMatchObject({ isError: true });
      resources.beginTurn(Date.now() + 60_000);
      const send = () =>
        server.call(
          "code60_collaborate",
          { to: "peer", message: "Check my reasoning." },
          new AbortController().signal,
        );
      expect(await send()).toMatchObject({ isError: false });
      expect(collaborate).toHaveBeenCalledOnce();
      assertBuildScope.mockImplementationOnce(() => {
        throw new Error("Not the current build");
      });
      expect(await send()).toMatchObject({ isError: true });
      expect(collaborate).toHaveBeenCalledOnce();
      expect(await call(other)).toMatchObject({ isError: true });
      expect(await call(own, AbortSignal.abort())).toMatchObject({ isError: true });
      expect(server.tools.find((tool) => tool.name === files)?.inputSchema).toMatchObject({
        properties: { cursor: { type: "object", required: ["specId", "path"] } },
      });
      const continuation = {
        action: "search",
        query: "guide",
        cursor: { specId: "cap", path: "Guide.md" },
      };
      expect(await server.call(files, continuation, new AbortController().signal)).toMatchObject({
        isError: false,
      });
      expect(specTool).toHaveBeenCalledWith(
        files,
        continuation,
        expect.objectContaining({ project: build.project }),
      );
      const scope = specTool.mock.calls[0]?.[2] as { signal: AbortSignal };
      expect(scope).toMatchObject({ project: "project", epoch: 1, build });
      expect(await call(own)).toMatchObject({ isError: false });
      expect(submit).toHaveBeenCalledWith({ ...args, kind: worker ? "result" : "verdict" });
      assertBuildScope.mockImplementationOnce(() => {
        throw new Error("Build reassigned.");
      });
      expect(await call(own)).toMatchObject({ isError: true });
      resources.endTurn();
      expect(scope.signal.aborted).toBe(true);
      expect(await call(own)).toMatchObject({ isError: true });
      await resources.close();
      resources.beginTurn(Date.now() + 60_000);
      expect(await call(own)).toMatchObject({ isError: true });
      expect(await send()).toMatchObject({ isError: true });
      expect(collaborate).toHaveBeenCalledOnce();
      expect(revoke).toHaveBeenCalledOnce();
      expect(submit).toHaveBeenCalledOnce();
    },
  );
});
