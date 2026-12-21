/** First-party plugin views; the rest of the renderer imports them only here. */
export { factoryApi } from "./factory/factory-api.js";
export { FactoryAppearanceSetting } from "./factory/factory-appearance-setting.js";
export { type FactoryFocus, FactoryPage } from "./factory/factory-page.js";
export { useFactorySpecSelection } from "./factory/factory-spec-dialog.js";
export { FactoryWallpaperSetting } from "./factory/factory-wallpaper-setting.js";
// The project filter and picker, which pages outside the plugins also list projects with.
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
export {
  lineRuns,
  specWork,
  taskSpecs,
  workflowFactoryItem,
  workflowSpec,
} from "./spec-work.js";
export { specsApi } from "./specs/specs-api.js";
export { type SpecChat, SpecDialog, SpecsPage } from "./specs/specs-page.js";
export type { ProjectChat, ProjectChatsApi } from "./tasks/project-chats.js";
export { projectGithubApi } from "./tasks/project-github.js";
export { ProjectTasksPage } from "./tasks/project-tasks-page.js";
export { projectTasksApi } from "./tasks/project-tasks-session.js";
