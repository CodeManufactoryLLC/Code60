import type { Orchestrator, RunEvent } from "../core/index.js";

type Turn = { signal: AbortSignal; finish(): void };

/** Live prompt boundaries only. Replaying a saved transcript never opens a charge. */
export class FactoryTurns {
  begin?: (specId: string) => Turn | undefined;
  private readonly active = new Map<string, Turn>();
  private readonly specByRun = new Map<string, string>();

  private end(id: string) {
    this.active.get(id)?.finish();
    this.active.delete(id);
    this.specByRun.delete(id);
  }

  observe(event: RunEvent, agent: Orchestrator, specId: string | undefined) {
    const id = event.runId;
    if (event.type === "status" && event.status === "waiting") {
      // The provider is waiting for a permission decision inside this turn.
      if (this.active.has(id)) {
        this.active.get(id)?.finish();
        this.active.delete(id);
      }
      return;
    }
    if (event.type === "status" && event.status === "running") {
      if (this.active.has(id)) return;
      specId = this.specByRun.get(id);
    } else if (event.type === "turnEnd" || event.type === "status") {
      this.end(id);
      return;
    } else if (event.type !== "prompt") return;
    this.end(id);
    if (!specId || !this.begin) return;
    const cancel = () => agent.cancelTurn(id);
    let charge: Turn | undefined;
    try {
      charge = this.begin(specId);
    } catch {
      // The build paused or ran out of time as this prompt started.
      cancel();
      return;
    }
    if (!charge) return;
    this.active.set(id, charge);
    this.specByRun.set(id, specId);
    charge.signal.addEventListener("abort", cancel, { once: true });
  }

  close(agent: Orchestrator) {
    for (const run of agent.runs()) this.end(run.id);
  }
}
