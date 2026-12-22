/** The Projects page and the project filter; the rest of the renderer imports them only here. */
export {
  ALL_PROJECTS,
  type PluginProject,
  ProjectFilter,
  ProjectPicker,
  pluginProjects,
  projectLabel,
  selectedPluginProject,
  storedProjectId,
} from "./projects.js";
export type { ProjectChat, ProjectChatsApi } from "./projects-page/project-chats.js";
export { projectGithubApi } from "./projects-page/project-github.js";
export { ProjectsPage } from "./projects-page/projects-page.js";
