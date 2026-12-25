import { stat } from "node:fs/promises";
import { basename } from "node:path";
import type { GitReadiness, Snapshot } from "../bridge/index.js";
import { buildProviderDescriptors, type HealthProviderDescriptor } from "./health-check.js";

/** Provider checks that touch the host's executable search path and launch probes. */
interface HealthProviderOperations {
  refreshPath(signal: AbortSignal): Promise<boolean>;
  detectProvider(id: string, signal: AbortSignal): Promise<void>;
  probeProvider(id: string, signal: AbortSignal): Promise<void>;
}

/** What Health Check reads from the application host that owns it. */
export interface HostHealthPorts {
  /** The current summary snapshot, without transcript or file payloads. */
  summary(): Snapshot;
  /** The configured launch command for a provider, when one is set up. */
  providerCommand(id: string): readonly [string, ...string[]] | undefined;
  /** Command identities saved by verified agent setup. */
  savedCommands(): Readonly<Record<string, string>> | undefined;
  /** Git readiness of one project directory, read without changing it. */
  probeGit(directory: string): Promise<GitReadiness>;
  readonly providers: HealthProviderOperations;
  readonly ragModelRoot: string;
}

/** Read-only host facts and provider checks for the Health Check service. */
export class HostHealth {
  constructor(private readonly ports: HostHealthPorts) {}

  providers(): HealthProviderDescriptor[] {
    return buildProviderDescriptors(
      this.ports.summary(),
      (id) => this.ports.providerCommand(id),
      this.ports.savedCommands(),
    );
  }

  refreshPath(signal: AbortSignal): Promise<boolean> {
    return this.ports.providers.refreshPath(signal);
  }

  detectProvider(id: string, signal: AbortSignal): Promise<void> {
    return this.ports.providers.detectProvider(id, signal);
  }

  probeProvider(id: string, signal: AbortSignal): Promise<void> {
    return this.ports.providers.probeProvider(id, signal);
  }

  ragModelRoot(): string {
    return this.ports.ragModelRoot;
  }

  /** Git readiness of every known project, loaded or not, read from its folder without loading it. */
  async projectGitStatuses(): Promise<
    Array<{
      id: string;
      label: string;
      status: "ready" | "no_commits" | "not_repository" | "error";
    }>
  > {
    return Promise.all(
      this.known().map(async (project) => {
        try {
          const readiness = await this.ports.probeGit(project.path);
          return {
            id: project.id,
            label: basename(project.path),
            status:
              readiness.status === "ready" ||
              readiness.status === "no_commits" ||
              readiness.status === "not_repository"
                ? readiness.status
                : ("error" as const),
          };
        } catch {
          return { id: project.id, label: basename(project.path), status: "error" as const };
        }
      }),
    );
  }

  /** Known projects, loaded or not, whose folder is missing or not a readable directory. */
  async projectFolderProblems(): Promise<Array<{ label: string; problem: string }>> {
    const found = await Promise.all(
      this.known().map(async (project) => {
        const label = basename(project.path);
        try {
          const info = await stat(project.path);
          return info.isDirectory() ? null : { label, problem: "the path is not a folder" };
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          return {
            label,
            problem: code === "ENOENT" ? "the folder is missing" : "the folder cannot be reached",
          };
        }
      }),
    );
    return found.filter((entry) => entry !== null);
  }

  /** Every project in the database, by its stored folder; a check needs no loaded runtime. */
  private known() {
    return this.ports.summary().knownProjects ?? [];
  }
}
