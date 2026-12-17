import { SelectItem } from "@carbon/react";
import type { OpenProject, PluginProjectRequest, ProjectEntry } from "../../bridge/index.js";
import { Select } from "../kit.js";

/** The folder name of a project path, for compact labels. Separators of every host are accepted. */
export function projectLabel(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/** A project a plugin page can show: any project the database knows, loaded or not. */
export interface PluginProject {
  /** Its stored ID, which plugin requests name it by. */
  id: string;
  path: string;
  /** Its runtime has a batch of work running. */
  active: boolean;
  /**
   * Its runtime is loaded: the project is open, so its Factory builds. An open project with
   * nothing running is loaded but not active.
   */
  loaded: boolean;
}

/** Every known project, in the order the database lists them, without repeats. */
export function pluginProjects(
  known: readonly ProjectEntry[],
  open: readonly OpenProject[],
): PluginProject[] {
  const active = new Set(open.flatMap((project) => (project.active && project.knownId) || []));
  const loaded = new Set(open.flatMap((project) => project.knownId ?? []));
  const seen = new Set<string>();
  const projects: PluginProject[] = [];
  for (const entry of known) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    projects.push({
      id: entry.id,
      path: entry.path,
      active: active.has(entry.id),
      loaded: loaded.has(entry.id),
    });
  }
  return projects;
}

/** The stored ID of the loaded project whose runtime is `instanceId`. */
export function storedProjectId(
  open: readonly OpenProject[],
  instanceId: string | null | undefined,
): string | undefined {
  return instanceId ? open.find((project) => project.id === instanceId)?.knownId : undefined;
}

/** The instance ID of the runtime of the known project `storedId`, while one is loaded. */
export function loadedProjectId(
  open: readonly OpenProject[],
  storedId: string | undefined,
): string | undefined {
  return storedId ? open.find((project) => project.knownId === storedId)?.id : undefined;
}

/** The chosen project while it is listed, otherwise the active one, otherwise the first. */
export function selectedPluginProject(
  projects: readonly PluginProject[],
  chosen: string | undefined,
): PluginProject | undefined {
  return (
    projects.find((project) => project.id === chosen) ??
    projects.find((project) => project.active) ??
    projects[0]
  );
}

export function pluginProjectIdentity(
  project: PluginProject | undefined,
  databaseEpoch: number | undefined,
): PluginProjectRequest | undefined {
  if (!project || databaseEpoch === undefined) return undefined;
  return { projectId: project.id, databaseEpoch };
}

/** Project picker shared by plugin pages; hidden when there is only one project. */
export function ProjectPicker({
  projects,
  project,
  className,
  inline = true,
  onChoose,
}: {
  projects: readonly PluginProject[];
  project: PluginProject | undefined;
  className?: string | undefined;
  /** The label beside the menu (the default), or above it. */
  inline?: boolean;
  onChoose(key: string): void;
}) {
  if (projects.length < 2 || !project) return null;
  return (
    <Select
      labelText="Project"
      inline={inline}
      size="sm"
      {...(className ? { className } : {})}
      value={project.id}
      onChange={(event) => onChoose(event.target.value)}
    >
      {projects.map((entry) => (
        <SelectItem key={entry.id} value={entry.id} text={projectLabel(entry.path)} />
      ))}
    </Select>
  );
}

/** The project filter's value that shows every project. */
export const ALL_PROJECTS = "";

/**
 * Project filter shared by plugin pages that list every project's items: All projects, or one.
 * Hidden when there is only one project.
 */
export function ProjectFilter({
  projects,
  value,
  className,
  inline = true,
  onChoose,
}: {
  projects: readonly PluginProject[];
  /** A project's stored ID, or `ALL_PROJECTS`. */
  value: string;
  className?: string | undefined;
  /** The label beside the menu (the default), or above it. */
  inline?: boolean;
  onChoose(value: string): void;
}) {
  if (projects.length < 2) return null;
  return (
    <Select
      labelText="Project"
      inline={inline}
      size="sm"
      {...(className ? { className } : {})}
      value={value}
      onChange={(event) => onChoose(event.target.value)}
    >
      <SelectItem value={ALL_PROJECTS} text="All projects" />
      {projects.map((entry) => (
        <SelectItem key={entry.id} value={entry.id} text={projectLabel(entry.path)} />
      ))}
    </Select>
  );
}
