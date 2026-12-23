import {
  formatAddress,
  isWorkstreamTool,
  parseGithubWriteTool,
  renderWorkstreamAssistant,
} from "../bridge/index.js";
import { samePath } from "../platform/index.js";
import type { TargetDispatch } from "./execution-host.js";
import { parseAssistantDispatch } from "./mcp-control.js";
import type { ActiveWorkstream, HostWorkstreams, WorkstreamToolScope } from "./plugins/index.js";

export interface AssistantWorkstreamPorts {
  workstreams(): HostWorkstreams;
  databaseEpoch(): number;
}

/** What one assistant may do in its workstream (REQ-8.1 to REQ-8.4). Its ids are Code60's own. */
export class AssistantWorkstream {
  constructor(
    private readonly ports: AssistantWorkstreamPorts,
    readonly id: string,
    private readonly assistantId: string,
  ) {}

  /** Its workstream while it is not archived and its database is connected. */
  current(): ActiveWorkstream | undefined {
    try {
      return this.ports
        .workstreams()
        .active()
        .find((workstream) => workstream.id === this.id);
    } catch {
      return undefined;
    }
  }

  private scope(): WorkstreamToolScope & { assistantId: string } {
    const workstream = this.current();
    if (!workstream) throw new Error("This assistant's workstream is archived or not available.");
    return {
      project: workstream.project,
      epoch: this.ports.databaseEpoch(),
      workstreamId: this.id,
      assistantId: this.assistantId,
    };
  }

  /** The rules it gets in place of Relay's, followed by the person's instructions. */
  rules(name: string, instructions: string): string {
    const workstream = this.current();
    return renderWorkstreamAssistant(
      {
        name,
        title: workstream?.title ?? "(not available now)",
        owner: formatAddress({ type: "workstream", id: this.id }),
        project: workstream?.project ?? "the workstream's project",
      },
      instructions,
      this.ports.workstreams().ownPromptText(this.id, "assistant"),
    );
  }

  /** When its next automatic turn may start: undefined for now (REQ-9.4). */
  heldUntil(): number | undefined {
    return this.ports.workstreams().heldUntil(this.id);
  }

  requireTime(): void {
    this.ports.workstreams().requireTime(this.scope());
  }

  /** What changed since this schedule's last run; undefined when that cannot be told. */
  async news(scheduleId: string): Promise<string[] | undefined> {
    if (!this.current()) return undefined;
    return this.ports.workstreams().watched(this.scope(), scheduleId);
  }

  tool(name: string, args: unknown): Promise<unknown> {
    if (!isWorkstreamTool(name) || name === "code60_ask_person" || name === "code60_review")
      throw new Error("Only a workstream's Work Owner can use this tool.");
    return this.ports.workstreams().tool(name, args, this.scope());
  }

  /** A GitHub change goes through the workstream's limit; undefined for another project's. */
  async github(
    name: Parameters<typeof parseGithubWriteTool>[0],
    args: unknown,
    project: string,
  ): Promise<unknown> {
    const scope = this.scope();
    if (!(await samePath(project, scope.project).catch(() => false))) return undefined;
    return this.ports.workstreams().github(parseGithubWriteTool(name, args), scope);
  }

  /** The subagent a dispatch asks for: for one of its tasks, on a branch of its own. */
  dispatch(args: unknown) {
    const { workstreamTask, ...request } = parseAssistantDispatch(args);
    const scope = this.scope();
    this.ports.workstreams().requireTime(scope);
    this.ports.workstreams().requireTask(scope, workstreamTask);
    return {
      task: workstreamTask,
      request: {
        ...request,
        cwd: scope.project,
        workspaceMode: "worktree",
        exploratory: true,
      } satisfies Omit<TargetDispatch, "provider"> & {
        provider?: string | undefined;
        scope: string;
      },
    };
  }

  link(task: string, agent: { id: string; label?: string | undefined }): Promise<void> {
    return this.ports.workstreams().linkAgent(this.scope(), task, agent);
  }
}
