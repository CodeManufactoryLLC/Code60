import {
  type CodeModeOffAction,
  type CodexSetupIdentity,
  type OrchestrationProvider,
  type ProviderAction,
  type ProviderSetupIdentity,
  type ProviderSetupStart,
  type ProviderSetupSubmission,
  parseOrchestrationProvider,
  parseProviderAction,
  type SetupAttempt,
  type SetupBegin,
  type SetupIdentity,
} from "../bridge/index.js";
import type { Config, CoreDeps } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import { probeAgent } from "./agent-connection.js";
import type { AgentSetup } from "./agent-setup.js";
import { CodeModeSettings } from "./code-mode-settings.js";
import { GlobalRules } from "./global-rules.js";
import { Keybindings } from "./keybindings.js";
import type { DesktopPreferences } from "./preferences.js";
import { providerDisplayName } from "./provider-catalog.js";
import type { ManagedProviderUpdates } from "./provider-runtime.js";

/** What provider management reads from the application host that owns it. */
export interface HostProvidersPorts {
  agentSetup: AgentSetup;
  agents: CoreDeps["agents"];
  preferences: DesktopPreferences;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Reads config.json and publishes it as the current configuration. */
  reloadConfig(): Promise<Config>;
  config(): Config | undefined;
  requireEnabled(provider: string): void;
  orchestration(): OrchestrationProvider;
  setOrchestration(value: OrchestrationProvider): void;
  /** Forces live project chats to be replaced on the next sync. */
  resetChatIdentity(): void;
  syncOrchestrationChat(primaryChanged?: boolean): Promise<void>;
  /** Reserves the Relay runtime for a provider change; returns its release. */
  beginProviderChange(requiresIdle?: boolean): (() => void) | undefined;
  cancelSearchSummary(): Promise<void>;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Provider setup, primary selection and the orchestration connection test. */
export class HostProviders {
  /** Settings → Rules: the user's rules sent to every agent session this host starts. */
  readonly globalRules: GlobalRules;
  /** Settings → Keyboard Shortcuts: the user's keymap, shared by every window. */
  readonly keybindings: Keybindings;
  /** Settings → Providers: the providers Code Mode is turned off for. */
  readonly codeMode: CodeModeSettings;

  constructor(private readonly ports: HostProvidersPorts) {
    this.globalRules = new GlobalRules(ports.preferences);
    this.keybindings = new Keybindings(ports.preferences);
    this.codeMode = new CodeModeSettings(ports.preferences);
  }

  /** Start upgrades in the background. Only callers using that provider wait for its pin. */
  upgradeManaged(updates: ManagedProviderUpdates, warn: (warning: string) => void) {
    const config = this.ports.config();
    for (const name of this.ports.agentSetup.enabled) {
      const command = config?.agents[name]?.command;
      if (!command) continue;
      void updates.ensure({ name, command }).catch(() => {
        warn(
          `Could not update the managed ${providerDisplayName(name)} installation. Code60 will retry on the next launch.`,
        );
      });
    }
  }

  /** Setup and health checks use the same agent launcher and environment as ordinary work. */
  probe(
    name: string,
    command: readonly [string, ...string[]],
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
  ) {
    return probeAgent(
      this.ports.agents,
      {
        name,
        command,
        env: Object.fromEntries(
          Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
      },
      signal,
    );
  }

  /** Reads saved auto-approval and global rules at startup; a failed read becomes a warning. */
  async restoreSettings(warnings: string[]): Promise<void> {
    const orchestration = this.ports.orchestration();
    try {
      orchestration.allowAll = (await this.ports.preferences.orchestrationAutoApproval?.()) ?? true;
    } catch {
      orchestration.allowAll = false;
      warnings.push(
        "Could not read Code60 auto-approval. Permission requests will require review.",
      );
    }
    try {
      orchestration.githubAutoApproval =
        (await this.ports.preferences.githubAutoApproval?.()) ?? false;
    } catch {
      orchestration.githubAutoApproval = false;
      warnings.push(
        "Could not read GitHub auto-approval. Code60 will ask before each GitHub change an agent makes.",
      );
    }
    try {
      await this.globalRules.load();
    } catch {
      warnings.push(
        "Could not read the saved global rules, so agents do not receive them. The saved file was preserved.",
      );
    }
    try {
      await this.codeMode.load();
    } catch {
      warnings.push(
        "Could not read the saved Code Mode choices, so every provider uses its default. The saved file was preserved.",
      );
    }
    try {
      await this.keybindings.load();
    } catch {
      warnings.push(
        "Could not read the saved keyboard shortcuts, so the defaults apply. The saved file was preserved.",
      );
    }
  }

  /** True while a provider change is being applied. */
  providerMutation = false;

  private connectionTest: { abort: AbortController; done: Promise<void> } | undefined;

  providerAction(value: ProviderAction): Promise<void> {
    const request = parseProviderAction(value);
    if (this.providerMutation)
      return Promise.reject(new Error("Wait for the provider change to finish"));
    this.providerMutation = true;
    this.ports.changed();
    return this.ports
      .exclusive(async () => {
        // Choosing a verified default leaves running turns on their existing providers.
        const disconnectLast =
          request.type === "disconnect" && this.ports.agentSetup.enabled.length === 1;
        const release = this.ports.beginProviderChange(disconnectLast);
        try {
          await this.ports.reloadConfig();
          await this.cancelOrchestrationTest();
          const primary = this.ports.agentSetup.record?.primary ?? null;
          const record = await this.ports.agentSetup.manage(request);
          // Set as Primary, or a move into or out of position 1, changes the primary; a null
          // record means the only provider was disconnected, so there is no primary left.
          if (record === null || record.primary !== primary) {
            await this.ports.cancelSearchSummary();
            if (!record) this.ports.resetChatIdentity();
            this.ports.setOrchestration({
              ...this.ports.orchestration(),
              provider: record?.primary ?? null,
              connection: "idle",
              error: null,
            });
          }
          await this.ports.syncOrchestrationChat(record !== null && record.primary !== primary);
        } finally {
          release?.();
        }
      })
      .finally(() => {
        this.providerMutation = false;
        this.ports.changed();
      });
  }

  beginAgentSetup(request: SetupBegin): Promise<void> {
    return this.ports.exclusive(async () => {
      await this.cancelOrchestrationTest();
      await this.ports.reloadConfig();
      this.ports.agentSetup.begin(request);
    });
  }

  async attemptAgentSetup(request: SetupAttempt): Promise<void> {
    const { done } = await this.ports.exclusive(async () => {
      await this.ports.reloadConfig();
      return { done: this.ports.agentSetup.attempt(request) };
    });
    await done;
  }

  cancelAgentSetup(request?: SetupIdentity): Promise<void> {
    return this.ports.agentSetup.cancel(request);
  }

  /** The Debugger's install repair for a connected provider; returns why it refused, if it did. */
  installProviderForRepair(provider: string): string | undefined {
    return this.ports.agentSetup.installForRepair(provider);
  }

  startCodexSetup(request: SetupIdentity, owner: string, install: boolean) {
    return this.ports.exclusive(async () => {
      await this.ports.reloadConfig();
      return this.ports.agentSetup.startCodex(request, owner, install);
    });
  }

  startProviderSetup(request: ProviderSetupStart, owner: string, install: boolean) {
    return this.ports.agentSetup.startProvider(request, owner, install);
  }

  readProviderSetup(request: ProviderSetupIdentity, owner: string) {
    return this.ports.agentSetup.readProvider(request, owner);
  }

  submitProviderSetup(request: ProviderSetupSubmission, owner: string) {
    this.ports.agentSetup.submitProvider(request, owner);
  }

  cancelProviderSetup(request: ProviderSetupIdentity, owner: string) {
    return this.ports.agentSetup.cancelProvider(request, owner);
  }

  readCodexSetup(request: CodexSetupIdentity, owner: string) {
    return this.ports.agentSetup.readCodex(request, owner);
  }

  cancelCodexSetup(request: CodexSetupIdentity, owner: string) {
    return this.ports.agentSetup.cancelCodex(request, owner);
  }

  abandonAgentSetup(request: SetupIdentity): Promise<void> {
    return this.ports.exclusive(() => this.ports.agentSetup.abandon(request));
  }

  finishAgentSetup(request: SetupIdentity): Promise<void> {
    return this.ports.exclusive(async () => {
      await this.ports.reloadConfig();
      const mode = this.ports.agentSetup.snapshot().session?.mode;
      const record = await this.ports.agentSetup.finish(request);
      if (mode === "primary") {
        await this.ports.cancelSearchSummary();
        this.ports.resetChatIdentity();
      }
      this.ports.setOrchestration({
        ...this.ports.orchestration(),
        provider: record.primary,
        connection: "idle",
        error: null,
      });
      await this.ports.syncOrchestrationChat();
      this.ports.changed();
    });
  }

  setOrchestrationAutoApproval(enabled: boolean): Promise<void> {
    return this.ports.exclusive(async () => {
      if (!this.ports.preferences.setOrchestrationAutoApproval)
        throw new Error("Orchestration settings cannot be saved");
      await this.ports.preferences.setOrchestrationAutoApproval(enabled);
      this.ports.setOrchestration({ ...this.ports.orchestration(), allowAll: enabled });
      this.ports.changed();
    });
  }

  /** Settings → Auto-Approve: agents' changes on GitHub, which `allowAll` never covers. */
  setGithubAutoApproval(enabled: boolean): Promise<void> {
    return this.ports.exclusive(async () => {
      if (!this.ports.preferences.setGithubAutoApproval)
        throw new Error("GitHub auto-approval cannot be saved");
      await this.ports.preferences.setGithubAutoApproval(enabled);
      this.ports.setOrchestration({ ...this.ports.orchestration(), githubAutoApproval: enabled });
      this.ports.changed();
    });
  }

  /** Settings → Providers: turns Code Mode off or back on for one provider's new sessions. */
  async setCodeModeOff(action: CodeModeOffAction): Promise<void> {
    await this.codeMode.set(action);
    this.ports.changed();
  }

  /** The project trust dialog's choice: every auto-approval off, so each action asks. */
  async disableAutoApproval(): Promise<void> {
    await this.setOrchestrationAutoApproval(false);
    if (this.ports.orchestration().githubAutoApproval) await this.setGithubAutoApproval(false);
  }

  setOrchestrationProvider(value: string | null): Promise<void> {
    const provider = parseOrchestrationProvider(value);
    if (!provider || provider !== this.ports.agentSetup.record?.primary)
      return Promise.reject(new Error("Use agent setup to change the primary"));
    this.ports.requireEnabled(provider);
    return this.ports.exclusive(async () => {
      if (provider !== null && !Object.hasOwn(this.ports.config()?.agents ?? {}, provider))
        throw new Error(`Unavailable provider: ${provider}`);
      await this.cancelOrchestrationTest();
      await this.ports.cancelSearchSummary();
      // Nothing to save: agent setup's primary is the orchestration provider.
      this.ports.setOrchestration({
        ...this.ports.orchestration(),
        provider,
        connection: "idle",
        error: null,
      });
      await this.ports.syncOrchestrationChat();
      this.ports.changed();
    });
  }

  async testOrchestrationProvider(): Promise<void> {
    const { done } = await this.ports.exclusive(async () => {
      if (this.ports.agentSetup.snapshot().session)
        throw new Error("Finish or cancel agent setup first");
      if (this.connectionTest) return { done: this.connectionTest.done };
      const provider = this.ports.orchestration().provider;
      const agent = provider === null ? undefined : this.ports.config()?.agents[provider];
      if (!provider || !agent || !Object.hasOwn(this.ports.config()?.agents ?? {}, provider))
        throw new Error("Select an available orchestration provider");
      this.ports.requireEnabled(provider);
      const abort = new AbortController();
      this.ports.setOrchestration({
        ...this.ports.orchestration(),
        connection: "testing",
        error: null,
      });
      this.ports.changed();
      const done = probeAgent(
        this.ports.agents,
        {
          name: provider,
          command: agent.command,
        },
        abort.signal,
      )
        .then(
          () => {
            this.ports.setOrchestration({
              ...this.ports.orchestration(),
              connection: "connected",
              error: null,
            });
          },
          (error: unknown) => {
            this.ports.setOrchestration({
              ...this.ports.orchestration(),
              connection: abort.signal.aborted ? "idle" : "failed",
              error: abort.signal.aborted ? null : diagnosticMessage(error),
            });
          },
        )
        .finally(() => {
          this.connectionTest = undefined;
          this.ports.changed();
        });
      this.connectionTest = { abort, done };
      return { done };
    });
    await done;
  }

  async cancelOrchestrationTest(): Promise<void> {
    const test = this.connectionTest;
    test?.abort.abort();
    await test?.done;
  }
}
