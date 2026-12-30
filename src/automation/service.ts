import { type CoreDeps, defaultDeps, type SessionResourceFactory } from "../core/index.js";
import { assertSupportedPlatform, code60Paths } from "../platform/index.js";
import { executionEvidence } from "./evidence.js";
import { createPromptActionHandler } from "./executor.js";
import { ActionRegistry } from "./handlers.js";
import { listenService, serviceRequest } from "./protocol.js";
import { Scheduler } from "./scheduler.js";
import type { ScheduleSignals } from "./schedules.js";
import { AutomationStore } from "./store.js";

export const automationRoot = (env: Readonly<NodeJS.ProcessEnv>) => code60Paths(env).automations;

interface SchedulerRuntimeOptions {
  listen?: boolean;
  admit?: () => boolean;
  /** Optional read-only built-in codebase search tools bound to a repository. */
  codeTools?: (repositoryPath: string) => SessionResourceFactory | undefined;
  /** Optional hook notified when a scheduled prompt targets a repository. */
  onRepositoryActive?: (repositoryPath: string) => void;
  /** How conversation schedules reach their owners. */
  signals?: ScheduleSignals;
}

export async function startSchedulerRuntime(
  env: Readonly<NodeJS.ProcessEnv>,
  deps: CoreDeps = defaultDeps(),
  options: boolean | SchedulerRuntimeOptions = false,
) {
  assertSupportedPlatform();
  const {
    listen = false,
    admit,
    codeTools,
    onRepositoryActive,
    signals,
  } = typeof options === "boolean" ? { listen: options } : options;
  const root = automationRoot(env);
  const store = await AutomationStore.open(root);
  const registry = new ActionRegistry([
    createPromptActionHandler(deps, env, undefined, {
      ...(codeTools ? { codeTools } : {}),
      ...(onRepositoryActive ? { onRepositoryActive } : {}),
    }),
  ]);
  const scheduler = new Scheduler(store, registry, undefined, signals);
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    await scheduler.initialize();
    const server = listen
      ? await listenService(
          root,
          (request) =>
            request.action === "transcript" || request.action === "diff"
              ? executionEvidence(scheduler, registry, request.executionId, request.action)
              : scheduler.request(request),
          (listener) => scheduler.onChange(listener),
        )
      : undefined;
    let ticking = false;
    timer = setInterval(() => {
      if (ticking || (admit && !admit())) return;
      ticking = true;
      void scheduler
        .tick()
        .catch(() => {})
        .finally(() => {
          ticking = false;
        });
    }, 1000);
    let stopping: Promise<void> | undefined;
    return {
      scheduler,
      get ticking() {
        return ticking;
      },
      request: (request: Parameters<typeof serviceRequest>[1]) =>
        request.action === "transcript" || request.action === "diff"
          ? executionEvidence(scheduler, registry, request.executionId, request.action)
          : scheduler.request(request),
      subscribe: (listener: (revision: number) => void) => scheduler.onChange(listener),
      stop() {
        stopping ??= (async () => {
          clearInterval(timer);
          await server?.close();
          await scheduler.stop();
          await store.close();
        })();
        return stopping;
      },
    };
  } catch (error) {
    clearInterval(timer);
    await scheduler.stop();
    await store.close();
    throw error;
  }
}

export function automationClient(env: Readonly<NodeJS.ProcessEnv>) {
  return (request: Parameters<typeof serviceRequest>[1]) =>
    serviceRequest(automationRoot(env), request);
}
