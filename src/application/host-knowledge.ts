import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { Command, PromptTemplates, RunConfiguration } from "../bridge/index.js";
import {
  availableCommands,
  DEFAULT_PROMPT_TEMPLATES,
  type KnowledgeOwner,
  planMarkdown,
} from "../bridge/index.js";
import { CODE60_VERSION, type Config } from "../core/index.js";
import type { AgentSetup } from "./agent-setup.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import {
  type Customization,
  DesktopKnowledge,
  type KnowledgeCaller,
  type KnowledgeRuntime,
} from "./knowledge.js";
import type { MemoryService } from "./memory-service.js";
import type { ProjectDatabase } from "./projects.js";
import { promptStates } from "./prompt-templates.js";
import type { RelayFiles } from "./relay-files.js";

/** What the knowledge read model reads from the application host that owns it. */
export interface HostKnowledgePorts {
  projects: Projects;
  relay: RelayRuntime | undefined;
  relayFiles: RelayFiles;
  memory: MemoryService;
  agentSetup: AgentSetup;
  closing(): boolean;
  /** True while the Relay view, not a project, is selected. */
  relaySelected(): boolean;
  /** The open project instance that owns a chat, if any. */
  chatOwner(id: string): ProjectOwner | undefined;
  database(): ProjectDatabase | undefined;
  commands(): Command[];
  configurations(): RunConfiguration[];
  config(): Config | undefined;
  savedPrompts(): Partial<PromptTemplates>;
  revision(): number;
}

/** Derived, read-only application knowledge for humans and conversation tools. */
export class HostKnowledge {
  constructor(private readonly ports: HostKnowledgePorts) {}

  readonly knowledge = new DesktopKnowledge({
    runtime: (caller) => this.knowledgeRuntime(caller),
    valid: (caller) => this.validKnowledgeCaller(caller),
    validOwner: (owner) => this.validKnowledgeOwner(owner),
    readView: async (caller, panel, tab) => {
      if (caller.kind === "relay") {
        if (tab.kind === "plan")
          return this.ports.relay?.owner(caller.conversationId)?.knowledgePlan(tab.planId);
        if (tab.kind === "file" && !tab.savedRevision)
          return panel.active && panel.open
            ? this.ports.relayFiles.knowledgePreview(
                tab.path,
                caller.conversationId,
                panel.fileSubscription,
              )
            : undefined;
        return undefined;
      }
      const owner = this.ports.projects.byId(caller.projectId);
      return this.ports.projects.run(owner, () => {
        const session = this.ports.projects.current.state.conversations.sessions.find(
          (s) => s.run?.id === caller.chatId,
        );
        if (!session) throw new Error("Conversation unavailable");
        if (tab.kind === "plan") {
          const plan = session.plans?.get(tab.planId);
          return plan && { ...plan, markdown: planMarkdown(plan) };
        }
        if (tab.kind === "revision") {
          const review = this.ports.projects.current.state.reviews?.get(tab.reviewId);
          if (review?.chatId !== caller.chatId)
            throw new Error("Review belongs to another conversation");
          return review.revisions.find((r) => r.id === tab.revisionId);
        }
        if (
          tab.kind === "file" &&
          !tab.savedRevision &&
          this.ports.projects.current.state.files?.preview?.path === tab.path &&
          this.ports.projects.current.state.files.context.projectId === owner.id &&
          this.ports.projects.current.state.files.context.databaseEpoch === owner.epoch
        )
          return this.ports.projects.current.state.files.preview;
        return undefined;
      });
    },
  });

  private validKnowledgeOwner(owner: KnowledgeOwner): void {
    if (this.ports.closing()) throw new Error("Desktop is closing");
    if (owner.kind === "project") {
      const runtime = this.ports.projects.byId(owner.projectId);
      if (runtime.epoch !== owner.databaseEpoch || !runtime.state.workspace)
        throw new Error("Stale project owner");
    } else {
      const relay = this.ports.relay?.owner(owner.conversationId)?.snapshot(true);
      if (relay?.conversationId !== owner.conversationId || relay.generation !== owner.generation)
        throw new Error("Stale Relay owner");
    }
  }

  private validKnowledgeCaller(caller: KnowledgeCaller): void {
    if (caller.kind === "relay") {
      this.validKnowledgeOwner(caller);
      return;
    }
    if (this.ports.closing()) throw new Error("Desktop is closing");
    // Chats remain usable before a project is opened, so the caller needs no workspace.
    const runtime = this.ports.projects.byId(caller.projectId);
    if (runtime.epoch !== caller.databaseEpoch) throw new Error("Stale project owner");
    const session = runtime.state.conversations.sessions.find((s) => s.run?.id === caller.chatId);
    if (
      !session ||
      session.revoked ||
      session.chatGeneration !== caller.generation ||
      !session.mcpGateway
    )
      throw new Error("Stale conversation");
  }

  knowledgeContext(session: ChatSession): string {
    try {
      return this.knowledge.context(this.knowledgeCaller(session));
    } catch {
      return "--- Code60 awareness unavailable. Do not infer current UI state or authority. ---";
    }
  }

  knowledgeHint(session: ChatSession): unknown {
    try {
      return this.knowledge.hint(this.knowledgeCaller(session));
    } catch {
      return { available: false };
    }
  }

  knowledgeCaller(session: ChatSession): KnowledgeCaller {
    const owner = this.ports.chatOwner(session.run?.id ?? "");
    if (!owner || !session.run) throw new Error("Conversation unavailable");
    return {
      kind: "project",
      projectId: owner.id,
      databaseEpoch: owner.epoch,
      chatId: session.run.id,
      generation: session.chatGeneration,
    };
  }

  private knowledgeRuntime(caller: KnowledgeCaller): KnowledgeRuntime {
    const projects: Record<string, unknown>[] = [];
    const conversations: Record<string, unknown>[] = [];
    const sessions: Record<string, unknown>[] = [];
    const relay = this.ports.relay?.snapshot(true);
    for (const applicationChat of this.ports.relay?.snapshots(true) ?? [])
      conversations.push({
        id: applicationChat.conversationId,
        kind: "relay",
        generation: applicationChat.generation,
        title: applicationChat.title,
        status: applicationChat.run?.status ?? "disconnected",
        historical: false,
        selected:
          this.ports.relaySelected() && relay?.conversationId === applicationChat.conversationId,
      });
    for (const owner of this.ports.projects.all()) {
      const state = owner.state;
      const workspace = state.workspace;
      if (workspace)
        projects.push({
          id: owner.id,
          databaseEpoch: owner.epoch,
          name: basename(workspace.dir),
          path: workspace.dir,
          selected: owner === this.ports.projects.selected,
        });
      for (const session of state.conversations.sessions) {
        if (!session.run) continue;
        conversations.push({
          id: session.run.id,
          kind: "project",
          projectId: owner.id,
          generation: session.chatGeneration,
          title: session.title ?? "Chat",
          archived: session.archived,
          status: session.run.status,
          historical: session.restored || !session.chat,
          selected:
            !this.ports.relaySelected() &&
            owner === this.ports.projects.selected &&
            session === state.conversations.current,
        });
      }
      if (!workspace) continue;
      const liveRuns = new Map(
        [...state.batches.keys()].flatMap((batch) => batch.runs()).map((run) => [run.id, run]),
      );
      for (const listed of state.history) {
        const live = liveRuns.get(listed.record.id);
        const owned = state.conversations.workerOwner(listed.record.id, workspace.dir);
        sessions.push({
          id: listed.record.id,
          projectId: owner.id,
          conversationId: owned?.run?.id ?? null,
          status: live?.status ?? listed.record.status,
          provider: listed.record.agent,
          historical: !live,
          target: workspace.dir,
        });
      }
    }
    for (const run of this.ports.relay?.workerSnapshot(true).runs ?? [])
      sessions.push({
        id: run.record.id,
        conversationId: run.relay?.conversationId,
        targetId: run.relay?.targetId,
        target: run.relay?.cwd,
        workspaceMode: run.relay?.workspaceMode,
        status: run.record.status,
        provider: run.record.agent,
        historical: false,
      });
    const state =
      caller.kind === "project" ? this.ports.projects.byId(caller.projectId).state : undefined;
    const session = state?.conversations.sessions.find(
      (s) => s.run?.id === (caller.kind === "project" ? caller.chatId : ""),
    );
    const customizations: Customization[] = [];
    if (this.ports.database()) {
      for (const command of availableCommands(this.ports.commands()))
        customizations.push({
          id: `command:${command.id}`,
          kind: "command",
          title: `$${command.name} · ${command.title}`,
          source: this.ports.commands().some((c) => c.id === command.id) ? "database" : "built-in",
          value: {
            name: command.name,
            title: command.title,
            description: command.description,
            prompt: command.prompt,
            usableInCallerComposer: caller.kind === "project",
          },
        });
      for (const configuration of this.ports.configurations())
        customizations.push({
          id: `configuration:${configuration.id}`,
          kind: "configuration",
          title: configuration.name,
          source: "database",
          value: { name: configuration.name, settings: configuration.settings },
        });
    }
    for (const prompt of promptStates(
      caller.kind === "relay"
        ? DEFAULT_PROMPT_TEMPLATES
        : (this.ports.config()?.prompts ?? DEFAULT_PROMPT_TEMPLATES),
      caller.kind === "relay" ? {} : this.ports.savedPrompts(),
    ))
      customizations.push({
        id: `prompt:${prompt.id}`,
        kind: "prompt",
        title: prompt.id,
        source: prompt.source,
        value: prompt.template,
      });
    customizations.push({
      id: "setting:runtime",
      kind: "setting",
      title: "Safe runtime settings",
      source: "application",
      value: {
        memory: {
          enabled: this.ports.memory.settings.enabled,
          retentionDays: this.ports.memory.settings.retentionDays,
        },
        maxParallel: this.ports.config()?.maxParallel ?? 4,
        turnTimeout: this.ports.config()?.turnTimeout ?? "30m",
        relayOperatingInstructions:
          caller.kind === "relay"
            ? "fixed application instructions; database/config overrides ignored"
            : null,
      },
    });
    const database = this.ports.database();
    return {
      revision: this.ports.revision(),
      version: CODE60_VERSION,
      database: database
        ? {
            id: createHash("sha256").update(database.path).digest("hex"),
            epoch: this.ports.projects.databaseEpoch,
          }
        : null,
      selectedProjectId: this.ports.projects.selected.state.workspace
        ? this.ports.projects.selected.id
        : null,
      selectedConversationId: this.ports.relaySelected()
        ? (relay?.conversationId ?? null)
        : (this.ports.projects.selected.state.conversations.current.run?.id ?? null),
      projects,
      conversations,
      sessions,
      providers: this.ports.agentSetup.complete ? this.ports.agentSetup.enabled : [],
      maxParallel: this.ports.config()?.maxParallel ?? 4,
      liveWorkers:
        session && state
          ? state.conversations.liveWorkerCount(session)
          : caller.kind === "relay"
            ? (this.ports.relay?.owner(caller.conversationId)?.knowledgeLiveWorkers() ?? 0)
            : 0,
      gitReady: state?.gitState ? state.gitState.status === "ready" : null,
      projectOpen: !!state?.workspace,
      projectPath: caller.kind === "project" ? (state?.workspace?.dir ?? null) : null,
      customizations,
    };
  }
}
