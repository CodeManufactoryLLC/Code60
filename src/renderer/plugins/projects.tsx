import { SelectItem, SelectItemGroup } from "@carbon/react";
import type { OpenProject, PluginProjectRequest, ProjectEntry } from "../../bridge/index.js";
import { Select } from "../kit.js";

/** The folder name of a project path, for compact labels. Separators of every host are accepted. */
export function projectLabel(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/** A project a plugin page can show: an open project, or a recent one that is not open. */
export interface PluginProject {
  key: string;
  path: string;
  /** Set for open projects, which are addressed by id. */
  projectId?: string;
  active: boolean;
}

/** Open projects first, then recent projects that are not open, newest first, without repeats. */
export function pluginProjects(
  open: readonly OpenProject[],
  recent: readonly ProjectEntry[],
): PluginProject[] {
  const opened = open.map((project) => ({
    key: `open:${project.id}`,
    path: project.path,
    projectId: project.id,
    active: project.active,
  }));
  const seen = new Set(opened.map((project) => project.path));
  const recents: PluginProject[] = [];
  for (const entry of recent) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    recents.push({ key: `recent:${entry.path}`, path: entry.path, active: false });
  }
  return [...opened, ...recents];
}

/** The chosen project while it is listed, otherwise the active one, otherwise the first. */
export function selectedPluginProject(
  projects: readonly PluginProject[],
  chosen: string | undefined,
): PluginProject | undefined {
  return (
    projects.find((project) => project.key === chosen) ??
    projects.find((project) => project.active) ??
    projects[0]
  );
}

export function pluginProjectIdentity(
  project: PluginProject | undefined,
  databaseEpoch: number | undefined,
): PluginProjectRequest | undefined {
  if (!project || databaseEpoch === undefined) return undefined;
  return project.projectId
    ? { projectId: project.projectId, databaseEpoch }
    : { projectPath: project.path, databaseEpoch };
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
  const groups = [
    { label: "Open", entries: projects.filter((entry) => entry.projectId) },
    { label: "Recent", entries: projects.filter((entry) => !entry.projectId) },
  ];
  return (
    <Select
      labelText="Project"
      inline={inline}
      size="sm"
      {...(className ? { className } : {})}
      value={project.key}
      onChange={(event) => onChoose(event.target.value)}
    >
      {groups.map(
        ({ label, entries }) =>
          entries.length > 0 && (
            <SelectItemGroup key={label} label={label}>
              {entries.map((entry) => (
                <SelectItem key={entry.key} value={entry.key} text={projectLabel(entry.path)} />
              ))}
            </SelectItemGroup>
          ),
      )}
    </Select>
  );
}
