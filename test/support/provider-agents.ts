import { type AgentSession, type AgentSpec, AgentStartError } from "../../src/agents/index.js";
import type { ModeChange, SessionState } from "../../src/core/types.js";
import { FakeAgents } from "../fakes.js";

export const spawnError = (text = "spawn ENOENT") => new AgentStartError(text, "");
export const signInError = () => new AgentStartError("Authentication required", "", true);

/** Start failures per provider, in order; `hang` waits until the start is aborted. */
export type Planned = Error | "hang";

/** Fake agents whose starts fail per provider as planned, then start normally. */
export class ProviderAgents extends FakeAgents {
  readonly planned = new Map<string, Planned[]>();
  /** Every start, by provider, in order, including failed ones. */
  readonly attempts: string[] = [];
  /** Every saved session option applied, as `provider:value`. */
  readonly applied: string[] = [];

  plan(provider: string, ...failures: Planned[]): this {
    this.planned.set(provider, failures);
    return this;
  }

  override async start(spec: AgentSpec, signal?: AbortSignal): Promise<AgentSession> {
    this.attempts.push(spec.name);
    const next = this.planned.get(spec.name)?.shift();
    if (next === "hang")
      return new Promise((_, reject) =>
        signal?.addEventListener("abort", () =>
          reject(new AgentStartError("agent start cancelled", "")),
        ),
      );
    if (next) throw next;
    const session = await super.start(spec, signal);
    const state: SessionState = {
      model: null,
      modes: null,
      usage: null,
      settings: {
        confirmed: true,
        reportedAt: "2026-11-16T00:00:00.000Z",
        controls: [
          {
            id: "model",
            category: "model",
            name: "Model",
            currentValue: "none",
            options: ["none", "claude-model", "codex-model", "droid-model"].map((value) => ({
              value,
              name: value,
            })),
          },
        ],
      },
    };
    return Object.assign(session, {
      sessionState: state,
      setMode: async (change: ModeChange) => {
        this.applied.push(`${spec.name}:${change.value}`);
        const control = state.settings?.controls[0];
        if (control) control.currentValue = change.value;
      },
    });
  }
}
