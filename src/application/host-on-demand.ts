import type { ProjectEntry } from "../bridge/index.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";

export interface HostOnDemandPorts {
  projects: Projects;
  knownProjects(): readonly ProjectEntry[];
  /** Folders a person opened, which startup opens again. */
  openPaths(): readonly string[];
  /** A folder load under way, opened by a person or on demand. */
  loading(path: string): Promise<ProjectOwner> | undefined;
  /** Loads a folder's runtime without selecting it or saving it as open. */
  load(path: string): Promise<ProjectOwner>;
  closing(): boolean;
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Stops the project's work in its own scope. */
  stop(owner: ProjectOwner): Promise<void>;
  ownsTerminals(projectId: string): boolean;
  watches(projectIds: readonly string[]): boolean;
  /** The runtime was removed; its chats may need listing again. */
  unloaded(owner: ProjectOwner): void;
  changed(): void;
}

/**
 * Runtimes a request or a view loaded by stored ID rather than a person opening them. They are
 * never selected, saved as open or moved up the recent list, and they unload after an idle
 * delay once nothing holds, shows, runs or watches them.
 */
export class HostOnDemand {
  /** How long an on-demand runtime stays loaded after its last use. */
  idleUnloadMs = 5 * 60_000;
  private readonly owners = new Set<ProjectOwner>();
  private readonly leases = new Map<ProjectOwner, number>();
  private readonly timers = new Map<ProjectOwner, ReturnType<typeof setTimeout>>();

  constructor(private readonly ports: HostOnDemandPorts) {}

  has(owner: ProjectOwner): boolean {
    return this.owners.has(owner);
  }

  /** The runtime of a known project by its stored ID, loading it on demand. */
  async ensure(id: string): Promise<ProjectOwner> {
    const known = this.ports.knownProjects().find((entry) => entry.id === id);
    if (!known) throw new Error("This project instance is no longer open");
    const loaded = this.ports.projects.find(known.path) ?? (await this.ports.loading(known.path));
    if (loaded) return loaded;
    const epoch = this.ports.projects.databaseEpoch;
    const owner = await this.ports.load(known.path);
    // A person may have opened it meanwhile; only a load of our own is on demand.
    if (!this.ports.openPaths().includes(known.path)) this.owners.add(owner);
    if (epoch !== this.ports.projects.databaseEpoch)
      throw new Error("This project or database instance is no longer open");
    this.ports.changed();
    return owner;
  }

  /** Runs an operation with a known project loaded and held, so it cannot unload meanwhile. */
  async lease<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const owner = await this.ensure(id);
    this.leases.set(owner, (this.leases.get(owner) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      const left = (this.leases.get(owner) ?? 1) - 1;
      if (left > 0) this.leases.set(owner, left);
      else this.leases.delete(owner);
      this.scheduleUnload(owner);
    }
  }

  /** A person opened an on-demand runtime: it stays loaded like any open project. */
  keep(owner: ProjectOwner): void {
    this.owners.delete(owner);
    clearTimeout(this.timers.get(owner));
    this.timers.delete(owner);
  }

  /** A database switch or shutdown revokes every runtime, so no unload is left to run. */
  forget(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.owners.clear();
    this.leases.clear();
  }

  /** Something stopped using projects: check each on-demand one again later. */
  recheck(): void {
    for (const owner of this.owners) this.scheduleUnload(owner);
  }

  scheduleUnload(owner: ProjectOwner): void {
    if (!this.owners.has(owner) || this.timers.has(owner) || this.ports.closing()) return;
    const timer = setTimeout(() => {
      this.timers.delete(owner);
      void this.unloadIfIdle(owner).catch(() => {});
    }, this.idleUnloadMs);
    timer.unref?.();
    this.timers.set(owner, timer);
  }

  /** Whether a view watches the project, by its instance ID or its stored ID. */
  watched(owner: ProjectOwner): boolean {
    const knownId = this.ports.knownProjects().find((entry) => entry.path === owner.key)?.id;
    return this.ports.watches([owner.id, ...(knownId ? [knownId] : [])]);
  }

  /** Nothing holds, shows, runs or watches the project: unloading it loses nothing. */
  idle(owner: ProjectOwner): boolean {
    const state = owner.state;
    return (
      !this.leases.has(owner) &&
      owner !== this.ports.projects.selected &&
      state.batches.size === 0 &&
      // A restored chat keeps its saved run; only a live process or task is work.
      !state.conversations.sessions.some(
        (session) => session.chat || session.browserChat || session.titleTask,
      ) &&
      state.reviewCaptures.size === 0 &&
      !state.taskOperation &&
      !this.ports.ownsTerminals(owner.id) &&
      !this.watched(owner)
    );
  }

  private unloadIfIdle(owner: ProjectOwner): Promise<void> {
    return this.ports.exclusive(async () => {
      if (!this.owners.has(owner) || owner.closed) return;
      if (!this.idle(owner)) return this.scheduleUnload(owner);
      await this.ports.stop(owner);
      this.owners.delete(owner);
      this.ports.projects.remove(owner);
      this.ports.unloaded(owner);
    });
  }
}
