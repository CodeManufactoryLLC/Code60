/** First-party plugin views; the rest of the renderer imports them only here. */
export { factoryApi } from "./factory/factory-api.js";
export { FactoryPage, type FactoryView } from "./factory/factory-page.js";
export { openSpecApi } from "./openspec/openspec-api.js";
export { OpenSpecPage } from "./openspec/openspec-page.js";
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
export { specWork, taskSpecs, workflowSpecs } from "./spec-work.js";
export { specsApi } from "./specs/specs-api.js";
export { type SpecChat, SpecsPage } from "./specs/specs-page.js";
export { ProjectTasksPage } from "./tasks/project-tasks-page.js";
export { projectTasksApi } from "./tasks/project-tasks-session.js";
