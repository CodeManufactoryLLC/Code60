/**
 * The gateway's connection lifecycle as one explicit state instead of independent flags.
 *
 * Two dimensions, never more:
 * - Backend phase: `running` → `quiescing` → `closing`. A failed quiesce returns to `running`;
 *   `closing` is terminal and implies all work has quiesced.
 * - At most one connection change at a time: a browser control transfer or a pairing-policy
 *   change. They are mutually exclusive by construction.
 * Uninstall preparation is an overlay on `running` that reserves execution owners before the
 * phase moves to `quiescing`.
 *
 * Each predicate names one gate the server applies; callers keep their own error messages.
 */
export type GatewayPhase = "running" | "quiescing" | "closing";
export type ConnectionChange = "control-transfer" | "pairing-change";

export class GatewayLifecycle {
  #phase: GatewayPhase = "running";
  #change: ConnectionChange | undefined;
  #preparingUninstall = false;

  get phase(): GatewayPhase {
    return this.#phase;
  }

  get change(): ConnectionChange | undefined {
    return this.#change;
  }

  get preparingUninstall(): boolean {
    return this.#preparingUninstall;
  }

  /** The listener is shutting down: every request and broker call is refused. */
  get closing(): boolean {
    return this.#phase === "closing";
  }

  /** Work is stopping or stopped (also true while closing). */
  get quiescing(): boolean {
    return this.#phase !== "running";
  }

  /** Background publication (alerts, scheduler sync) and roots changes must stand down. */
  get stopping(): boolean {
    return this.quiescing || this.#preparingUninstall;
  }

  /** New `/api/` browser traffic is refused while work stops or the pairing policy changes. */
  get refusesBrowserApi(): boolean {
    return this.quiescing || this.#change === "pairing-change";
  }

  /** An attached page's connection is no longer valid and must reconnect. */
  get connectionChanged(): boolean {
    return this.quiescing || this.#change !== undefined;
  }

  /** A connection change or uninstall preparation cannot start now. */
  get busy(): boolean {
    return this.quiescing || this.#change !== undefined || this.#preparingUninstall;
  }

  /** A browser control transfer cannot start now. */
  get controlTransferBlocked(): boolean {
    return this.#change !== undefined || this.#preparingUninstall;
  }

  /** Claims the single connection-change slot; call the returned function when finished. */
  beginChange(change: ConnectionChange): () => void {
    if (this.#change !== undefined)
      throw new Error(`Connection change ${change} overlaps ${this.#change}.`);
    this.#change = change;
    return () => {
      if (this.#change === change) this.#change = undefined;
    };
  }

  /** Stops accepting work. Closing stays closing. */
  quiesce(): void {
    if (this.#phase === "running") this.#phase = "quiescing";
  }

  /** Accepts work again after a quiesce that could not finish. Closing stays closing. */
  resume(): void {
    if (this.#phase === "quiescing") this.#phase = "running";
  }

  /** Terminal: all work has quiesced and the listener is closing. */
  close(): void {
    this.#phase = "closing";
  }

  beginUninstallPreparation(): void {
    this.#preparingUninstall = true;
  }

  endUninstallPreparation(): void {
    this.#preparingUninstall = false;
  }
}
