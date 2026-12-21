import { useEffect, useState } from "react";
import type { AllProjectTasks, Factory, Spec } from "../../../bridge/index.js";
import { type PluginProject, pluginProjectIdentity } from "../projects.js";
import { specModal } from "../specs/spec-modal.js";
import type { SpecTab } from "../specs/spec-overview-model.js";
import type { SpecsApi } from "../specs/specs-api.js";
import {
  type SpecChat,
  type SpecWork,
  type SpecWorkflowView,
  useSpecRefresh,
  useSpecTask,
  useSpecWorkspace,
} from "../specs/specs-page.js";
import type { LineGates } from "./factory-line-gates.js";

export interface FactorySpecTools {
  work: SpecWork;
  chat: SpecChat;
}

interface Opening {
  databaseKey: string;
  projectId: string;
  specId: string;
  epoch: number | undefined;
  trigger: HTMLButtonElement | undefined;
  /** Close the underlying stage list only when leaving Factory for Chats or Projects. */
  closeList?: (() => void) | undefined;
}

/** Only the selection outlives a database reset. The read and its contents stay on the keyed page. */
export function useFactorySpecSelection(databaseKey: string) {
  const [opening, setOpening] = useState<Opening>();
  return { databaseKey, opening, setOpening };
}

export type FactorySpecSelection = ReturnType<typeof useFactorySpecSelection>;

function factoryFocusTarget() {
  return (
    document.querySelector<HTMLElement>("dialog.factory-stage-modal[open] .factory-stage-specs") ??
    document.querySelector<HTMLElement>("dialog.factory-stage-modal[open]") ??
    document.querySelector<HTMLElement>("main.factory-page")
  );
}

export function unavailableSpec({ opening, setOpening }: FactorySpecSelection) {
  return (
    opening &&
    specModal(
      () => setOpening(undefined),
      "Spec",
      null,
      "Could not read the spec. The project or database is no longer available.",
      opening.trigger,
      factoryFocusTarget,
    )
  );
}

/** Keep the dialog on the line even when an update moves or removes its launching row. */
export function useFactorySpecDialog({
  selection,
  specTools,
  api,
  projects,
  databaseEpoch,
  revision,
  all,
  factories,
  workflow,
  gates,
}: {
  selection: FactorySpecSelection;
  specTools?: FactorySpecTools | undefined;
  api: SpecsApi | undefined;
  projects: readonly PluginProject[];
  databaseEpoch: number | undefined;
  revision: number | undefined;
  all: AllProjectTasks | undefined;
  factories: ReadonlyMap<string, Factory> | undefined;
  workflow: SpecWorkflowView | undefined;
  gates: LineGates | undefined;
}) {
  const { opening, setOpening, databaseKey } = selection;
  const close = () => setOpening(undefined);
  const [choice, onTab] = useState<SpecTab>();
  const [result, setResult] = useState<{ spec: Spec } | { error: string }>();
  const open = (
    projectId: string,
    specId: string,
    trigger?: HTMLButtonElement,
    closeList?: () => void,
  ) => {
    setResult(undefined);
    onTab(undefined);
    setOpening({ databaseKey, projectId, specId, epoch: databaseEpoch, trigger, closeList });
  };
  const project = projects.find((entry) => entry.id === opening?.projectId);
  const identity =
    opening && opening.databaseKey === databaseKey && opening.epoch === databaseEpoch
      ? pluginProjectIdentity(project, opening.epoch)
      : undefined;
  const available = !!identity && !!api;
  const [refresh, reload] = useSpecRefresh(available);
  // The opening identifies a single click, even when the same spec is reopened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening and available identify the project and epoch. A spec write refreshes the open revision.
  useEffect(() => {
    if (!opening || !identity || !api) {
      setResult(undefined);
      return;
    }
    let live = true;
    api.get({ ...identity, id: opening.specId }).then(
      (spec) => {
        if (live)
          setResult(
            spec?.id === opening.specId
              ? { spec }
              : { error: "Could not read the spec. The response did not match the selection." },
          );
      },
      () => {
        if (live) setResult({ error: "Could not read the spec. Close it and try again." });
      },
    );
    return () => {
      live = false;
    };
  }, [opening, available, api, revision, refresh]);

  const spec = available && result && "spec" in result ? result.spec : undefined;
  const error = result && "error" in result ? result.error : undefined;
  const factory = opening && factories?.get(opening.projectId);
  const task = all?.boards
    .find((board) => board.projectId === opening?.projectId)
    ?.tasks.find((entry) => entry.specId === opening?.specId);
  // The line only has a task summary. Read the approved outcome and delivery history too.
  const detail = useSpecTask(
    api,
    identity,
    spec?.id,
    specTools &&
      spec &&
      identity &&
      JSON.stringify([
        identity,
        spec.id,
        spec.revision,
        task?.revision,
        factory?.revision,
        factory?.items.find((item) => item.specId === spec.id)?.amendment?.id,
      ]),
  );
  const workspace = useSpecWorkspace({
    api,
    identity,
    project,
    spec,
    selected: spec && { ...spec, contextItems: spec.context.length },
    specTask: detail ?? (task && { ...task, factoryOn: factory?.enabled ?? false }),
    projectFactory: factory,
    gates,
    statuses: all,
    choice,
    onTab,
    reload,
    workflow,
    active: available,
    ...specTools,
  });
  if (!opening) return { open, dialog: null };
  if (!identity || !api) return { open, dialog: unavailableSpec(selection) };
  const dialog = specModal(
    close,
    spec?.title ?? "Spec",
    workspace,
    error,
    opening.trigger,
    factoryFocusTarget,
  );
  return { open, dialog };
}
