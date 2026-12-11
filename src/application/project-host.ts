import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ConfirmationId } from "../bridge/index.js";

/** The confirmation each closing project action asks for, with the folder it acts on. */
export function projectActionConfirmation(
  type: "close" | "remove" | "stop-folder",
  folder: string,
): [ConfirmationId, string] {
  if (type === "close")
    return [
      "close-project",
      `Close ${folder} and stop its project-owned work? Relay workers in this folder will keep running.`,
    ];
  if (type === "remove")
    return [
      "remove-project",
      `Close ${folder}, stop its project-owned work and remove it from recent projects? The folder and its saved chats and runs are not deleted, and you can add it again later.`,
    ];
  return [
    "stop-folder",
    `Stop project work and Relay workers in ${folder}? Other folders will keep running.`,
  ];
}

/** An instance is not a path: closing/reopening a directory never revives old work. */
export interface ProjectRuntime<State> {
  readonly id: string;
  readonly epoch: number;
  readonly key: string | null;
  readonly state: State;
  closed: boolean;
}

/** Application-owned registry, not a controller per project or a durable authority store. */
export class ProjectHost<State> {
  private readonly context = new AsyncLocalStorage<ProjectRuntime<State>>();
  private readonly projects = new Map<string, ProjectRuntime<State>>();
  private epoch = 0;
  private defaultRuntime: ProjectRuntime<State>;
  private selectedRuntime: ProjectRuntime<State>;

  /**
   * @param knownPath The folder of a known project by its stored ID, so a request may name a
   * project by that ID as well as by the instance ID of its runtime.
   */
  constructor(
    private readonly makeState: () => State,
    private readonly knownPath: (id: string) => string | undefined = () => undefined,
  ) {
    this.defaultRuntime = this.make(null);
    this.selectedRuntime = this.defaultRuntime;
  }

  private make(key: string | null): ProjectRuntime<State> {
    return { id: randomUUID(), epoch: this.epoch, key, state: this.makeState(), closed: false };
  }

  /**
   * The project the running operation was scoped to with `run`. There is no fallback to the
   * selected project: an entry point names its scope with `resolve`, `byId`, `implied` or
   * `selected` before any code reads project state.
   */
  get current(): ProjectRuntime<State> {
    const scope = this.context.getStore();
    if (!scope) throw new Error("No project scope: this operation did not name its project");
    return scope;
  }

  /** The scope of the running operation, or undefined outside any scope. */
  get scope(): ProjectRuntime<State> | undefined {
    return this.context.getStore();
  }

  /** The project shown in the interface. View state, never a command's implicit target. */
  get selected(): ProjectRuntime<State> {
    return this.selectedRuntime;
  }

  /**
   * The running scope, else the selected project. Only application lifecycle, serialization
   * and view publication may use this; a project command uses `resolve` or `implied`.
   */
  get scopeOrSelected(): ProjectRuntime<State> {
    return this.context.getStore() ?? this.selectedRuntime;
  }

  /**
   * The target of a command that named no open project: its caller's scope. Several projects
   * are open at once, so outside a scope the command is refused rather than sent to the
   * project shown.
   */
  implied(refusal = "This request needs the current project identity"): ProjectRuntime<State> {
    const scope = this.context.getStore();
    if (scope) return scope;
    throw new Error(refusal);
  }

  /** The open project a command addresses by opaque id and database epoch. */
  resolve(identity: {
    projectId?: string | undefined;
    databaseEpoch?: number | undefined;
  }): ProjectRuntime<State> {
    const runtime =
      identity.projectId === undefined ? this.implied() : this.byId(identity.projectId);
    this.assertCurrent(runtime);
    if (identity.databaseEpoch !== undefined && identity.databaseEpoch !== runtime.epoch)
      throw new Error("This project or database instance is no longer open");
    return runtime;
  }

  get fallback(): ProjectRuntime<State> {
    return this.defaultRuntime;
  }

  get databaseEpoch(): number {
    return this.epoch;
  }

  all(): ProjectRuntime<State>[] {
    return [this.defaultRuntime, ...this.projects.values()];
  }

  find(key: string): ProjectRuntime<State> | undefined {
    return this.projects.get(key);
  }

  /** The open project by the instance ID of its runtime or by its stored ID. */
  byId(id: string): ProjectRuntime<State> {
    const known = this.knownPath(id);
    const runtime = this.all().find(
      (entry) => entry.id === id || (known !== undefined && entry.key === known),
    );
    if (!runtime)
      throw new Error(
        known === undefined
          ? "This project instance is no longer open"
          : "Open this project before using it",
      );
    this.assertCurrent(runtime);
    return runtime;
  }

  open(key: string): ProjectRuntime<State> {
    const previous = this.projects.get(key);
    if (previous) return previous;
    if (this.projects.size >= 64) throw new Error("Close a project before opening another");
    const runtime = this.make(key);
    this.projects.set(key, runtime);
    return runtime;
  }

  select(runtime: ProjectRuntime<State>): void {
    this.assertCurrent(runtime);
    this.selectedRuntime = runtime;
  }

  assertCurrent(runtime: ProjectRuntime<State>): void {
    if (
      runtime.closed ||
      runtime.epoch !== this.epoch ||
      (runtime !== this.defaultRuntime && this.projects.get(runtime.key ?? "") !== runtime)
    )
      throw new Error("This project or database instance is no longer open");
  }

  /** Callers stop every owner successfully before removing its runtime. */
  remove(runtime: ProjectRuntime<State>): void {
    this.assertCurrent(runtime);
    if (runtime === this.defaultRuntime)
      throw new Error("The application context cannot be closed");
    runtime.closed = true;
    this.projects.delete(runtime.key ?? "");
    if (this.selectedRuntime === runtime)
      this.selectedRuntime = [...this.projects.values()].at(-1) ?? this.defaultRuntime;
  }

  /** Cleanup is deliberately external, so failure cannot silently forget a process owner. */
  replaceDatabase(): void {
    for (const runtime of this.all()) runtime.closed = true;
    this.projects.clear();
    this.epoch++;
    this.defaultRuntime = this.make(null);
    this.selectedRuntime = this.defaultRuntime;
  }

  run<T>(runtime: ProjectRuntime<State>, operation: () => T): T {
    return this.context.run(runtime, operation);
  }

  /** EventEmitter listeners do not inherit the registration's async context. */
  bind<Args extends unknown[]>(listener: (...args: Args) => void): (...args: Args) => void {
    const runtime = this.scopeOrSelected;
    return (...args) => {
      if (runtime.closed || runtime.epoch !== this.epoch) return;
      this.run(runtime, () => listener(...args));
    };
  }
}
