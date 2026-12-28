import {
  CAMPAIGN_HOME_RESULTS,
  type CampaignRuleTool,
  type CampaignTaskOwnerRef,
  formatAddress,
  isCampaignTool,
  parseGithubWriteTool,
  renderCampaignAssistant,
  renderCampaignSideChat,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import { diagnosticMessage, samePath } from "../platform/index.js";
import type { CampaignHomeTabs } from "./campaign-home-tabs.js";
import type { TargetDispatch } from "./execution-host.js";
import { parseAssistantDispatch } from "./mcp-control.js";
import type { ActiveCampaign, CampaignToolScope, HostCampaigns } from "./plugins/index.js";

export interface AssistantCampaignPorts {
  campaigns(): HostCampaigns;
  databaseEpoch(): number;
  /** Agents' opens of the Campaign Home tab; absent where no page can be asked. */
  home?(): CampaignHomeTabs;
}

/** What one assistant may do in its campaign (REQ-8.1 to REQ-8.4). Its ids are Code60's own. */
export class AssistantCampaign {
  constructor(
    private readonly ports: AssistantCampaignPorts,
    readonly id: string,
    private readonly assistantId: string,
    /** It is a side chat: the side chat rules, and no special instructions. */
    private readonly side = false,
  ) {}

  /** Its campaign while it is not archived and its database is connected. */
  current(): ActiveCampaign | undefined {
    try {
      return this.ports
        .campaigns()
        .active()
        .find((campaign) => campaign.id === this.id);
    } catch {
      return undefined;
    }
  }

  private scope(): CampaignToolScope & { assistantId: string } {
    const campaign = this.current();
    if (!campaign) throw new Error("This assistant's campaign is archived or not available.");
    return {
      project: campaign.project,
      epoch: this.ports.databaseEpoch(),
      campaignId: this.id,
      assistantId: this.assistantId,
    };
  }

  /**
   * The rules it gets in place of Relay's: an assistant's, by its campaign's own file when it
   * has one, followed by the person's instructions; a side chat's built-in ones and nothing more.
   */
  rules(name: string, instructions: string): string {
    const campaign = this.current();
    const fields = {
      title: campaign?.title ?? "(not available now)",
      owner: formatAddress({ type: "campaign", id: this.id }),
      project: campaign?.project ?? "the campaign's project",
    };
    if (this.side) return renderCampaignSideChat(fields);
    return renderCampaignAssistant(
      { name, ...fields },
      instructions,
      this.ports.campaigns().ownPromptText(this.id, "assistant"),
    );
  }

  /** Its campaign's rules as they lead each of its turns and its subagents' turns. */
  campaignRules(): string | undefined {
    return this.ports.campaigns().rulesText(this.id);
  }

  /** The rule tools, for this assistant: the campaign's own from its session (A-006). */
  ruleTool(name: CampaignRuleTool, args: unknown): Promise<unknown> {
    return this.ports.campaigns().ruleTool(name, args, this.scope());
  }

  /** When its next automatic turn may start: undefined for now (REQ-9.4). */
  heldUntil(): number | undefined {
    return this.ports.campaigns().heldUntil(this.id);
  }

  requireTime(): void {
    this.ports.campaigns().requireTime(this.scope());
  }

  /** What changed since this schedule's last run; undefined when that cannot be told. */
  async news(scheduleId: string): Promise<string[] | undefined> {
    if (!this.current()) return undefined;
    return this.ports.campaigns().watched(this.scope(), scheduleId);
  }

  tool(name: string, args: unknown, caller?: AbortSignal): Promise<unknown> {
    if (!isCampaignTool(name) || name === "code60_ask_person")
      throw new Error("Only a campaign's Work Owner can use this tool.");
    return this.ports.campaigns().tool(name, args, this.scope(), caller);
  }

  /** Opens the Campaign Home tab of this assistant's own chat, for its own campaign. */
  async openHome(args: unknown, cancelled?: AbortSignal): Promise<{ result: string }> {
    const home = this.ports.home?.();
    const chat = { kind: "assistant", id: this.assistantId } as const;
    const result = home
      ? await home.open({ campaign: this.id, chat }, args, cancelled)
      : CAMPAIGN_HOME_RESULTS.unshown;
    return { result };
  }

  /** The Campaign Home tool for its subagents, each for the subagent's own chat. */
  homeResources(): SessionResourceFactory | undefined {
    return this.ports
      .home?.()
      .resources((runId) => ({ campaign: this.id, chat: { kind: "worker", id: runId } }));
  }

  /** A GitHub change goes through the campaign's limit; undefined for another project's. */
  async github(
    name: Parameters<typeof parseGithubWriteTool>[0],
    args: unknown,
    project: string,
  ): Promise<unknown> {
    const scope = this.scope();
    if (!(await samePath(project, scope.project).catch(() => false))) return undefined;
    return this.ports.campaigns().github(parseGithubWriteTool(name, args), scope);
  }

  /** The subagent a dispatch asks for: for one of its tasks, on a branch of its own. */
  dispatch(args: unknown) {
    const { campaignTask, ...request } = parseAssistantDispatch(args);
    const scope = this.scope();
    this.ports.campaigns().requireTime(scope);
    this.ports.campaigns().requireTask(scope, campaignTask);
    return {
      task: campaignTask,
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
    return this.ports.campaigns().linkAgent(this.scope(), task, agent);
  }

  /** It was archived or removed: the tasks it owned have no owner now (REQ-006). */
  ended(reason: string): Promise<number> {
    return this.cleared({ kind: "assistant", id: this.assistantId }, reason);
  }

  /** One of its subagents ended: the tasks that subagent owned have no owner now. */
  workerEnded(runId: string): Promise<number> {
    return this.cleared({ kind: "worker", id: runId }, "its run ended");
  }

  private cleared(owner: CampaignTaskOwnerRef, reason: string): Promise<number> {
    return this.ports
      .campaigns()
      .ownerEnded(this.id, owner, reason, this.ports.databaseEpoch())
      .catch((error: unknown) => {
        process.emitWarning(`Could not clear a task's owner: ${diagnosticMessage(error)}`);
        return 0;
      });
  }
}
