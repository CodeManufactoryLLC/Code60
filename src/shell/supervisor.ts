/** The part of an owned backend process the supervisor needs. */
export interface BackendProcess {
  readonly pid: number;
  readonly exited: Promise<unknown>;
  hasExited(): boolean;
  stop(graceMs?: number): Promise<void>;
}

/**
 * The backend that answers management requests. `parentPid` is its parent's process identifier:
 * on Windows the owned process is the host helper, which runs the backend as its own child.
 */
export interface RunningBackend {
  readonly pid: number;
  readonly parentPid: number | null;
}

/** What the supervisor needs from the outside world; tests supply in-memory versions. */
export interface SupervisorPorts {
  /** Starts the backend on the bundled Node.js as an owned process. */
  spawn(): Promise<BackendProcess>;
  /** The backend that currently answers management requests, or null. */
  runningBackend(): Promise<RunningBackend | null>;
  /** The address the window loads. */
  origin(): Promise<string>;
  /** Asks the backend to finish its work and stop accepting requests. */
  shutdown(): Promise<void>;
  /** Waits; tests advance a fake clock instead. */
  wait(milliseconds: number): Promise<void>;
  now(): number;
}

export type BackendState =
  | { kind: "starting" }
  | { kind: "ready"; origin: string; owned: boolean }
  | { kind: "failed"; reason: string }
  | { kind: "stopping" }
  | { kind: "stopped" };

export interface SupervisorOptions {
  /** How long a started backend has to answer its first management request. */
  startupMs?: number;
  pollMs?: number;
  /** How many times an unexpectedly ended backend is restarted before giving up. */
  restarts?: number;
  /** Grace period given to the backend process after it was asked to shut down. */
  stopGraceMs?: number;
  onChange?: (state: BackendState) => void;
}

const DEFAULTS = { startupMs: 60_000, pollMs: 100, restarts: 3, stopGraceMs: 15_000 };

/**
 * Starts, watches and stops the one backend this shell owns (KB-ARCH-008 section 2.3). The shell
 * holds no project, run or credential logic: it only knows whether a backend answers, and where.
 *
 * If a backend already runs against the same state (for example one started from a source
 * checkout), the supervisor attaches to it and never stops it, because it does not own it.
 */
export class BackendSupervisor {
  #state: BackendState = { kind: "stopped" };
  #child: BackendProcess | undefined;
  #starting: Promise<string> | undefined;
  #stopping: Promise<void> | undefined;
  #restartsLeft: number;
  readonly #options: Required<Omit<SupervisorOptions, "onChange">>;
  readonly #onChange: ((state: BackendState) => void) | undefined;

  constructor(
    private readonly ports: SupervisorPorts,
    options: SupervisorOptions = {},
  ) {
    this.#options = { ...DEFAULTS, ...options };
    this.#onChange = options.onChange;
    this.#restartsLeft = this.#options.restarts;
  }

  get state(): BackendState {
    return this.#state;
  }

  #set(state: BackendState): void {
    this.#state = state;
    this.#onChange?.(state);
  }

  /** Starts the backend, or attaches to one already running. Resolves with the address to load. */
  start(): Promise<string> {
    if (this.#stopping) return Promise.reject(new Error("Code60 is stopping."));
    if (this.#state.kind === "ready") return Promise.resolve(this.#state.origin);
    this.#starting ??= this.#start().finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  /** A user-requested retry after a failure restores the automatic restart allowance. */
  retry(): Promise<string> {
    this.#restartsLeft = this.#options.restarts;
    return this.start();
  }

  async #start(): Promise<string> {
    this.#set({ kind: "starting" });
    try {
      if ((await this.ports.runningBackend().catch(() => null)) !== null) {
        const origin = await this.ports.origin();
        this.#set({ kind: "ready", origin, owned: false });
        return origin;
      }
      const child = await this.ports.spawn();
      this.#child = child;
      const deadline = this.ports.now() + this.#options.startupMs;
      for (;;) {
        if (child.hasExited()) throw new Error("The Code60 backend stopped while starting.");
        // Only our own child counts: another backend answering here would own the state instead.
        // The owned process is the backend itself, or on Windows the helper that runs it.
        const running = await this.ports.runningBackend().catch(() => null);
        if (running && (running.pid === child.pid || running.parentPid === child.pid)) break;
        if (this.ports.now() >= deadline)
          throw new Error("The Code60 backend did not become ready in time.");
        await this.ports.wait(this.#options.pollMs);
      }
      const origin = await this.ports.origin();
      this.#set({ kind: "ready", origin, owned: true });
      void child.exited.then(() => this.#ended(child));
      return origin;
    } catch (error) {
      const child = this.#child;
      this.#child = undefined;
      if (child && !child.hasExited()) await child.stop(0).catch(() => {});
      const reason = error instanceof Error ? error.message : "The Code60 backend could not start.";
      this.#set({ kind: "failed", reason });
      throw error;
    }
  }

  /** The owned backend ended without being asked to: restart it a bounded number of times. */
  #ended(child: BackendProcess): void {
    if (this.#child !== child || this.#stopping) return;
    this.#child = undefined;
    if (this.#restartsLeft <= 0) {
      this.#set({ kind: "failed", reason: "The Code60 backend stopped unexpectedly." });
      return;
    }
    this.#restartsLeft--;
    // Leave "ready" first: start() returns the old address while the state still says ready.
    this.#set({ kind: "starting" });
    void this.start().catch(() => {});
  }

  /**
   * Stops the backend this shell started and waits until it is gone. Interactive and scheduled
   * work stop together with it (SEC-1.2.9). A backend the shell only attached to keeps running.
   */
  stop(): Promise<void> {
    this.#stopping ??= (async () => {
      await this.#starting?.catch(() => {});
      const child = this.#child;
      this.#child = undefined;
      this.#set({ kind: "stopping" });
      try {
        if (child && !child.hasExited()) {
          // Let the backend finish cleanly first; the grace period bounds a backend that cannot.
          await this.ports.shutdown().catch(() => {});
          await child.stop(this.#options.stopGraceMs);
        }
      } finally {
        this.#set({ kind: "stopped" });
      }
    })();
    return this.#stopping;
  }
}
