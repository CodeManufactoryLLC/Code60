import { useEffect, useState } from "react";
import type { AllProjectTasks, Factory, Spec } from "../../../bridge/index.js";
import { ErrorNotice, errorMessage, Modal } from "../../kit.js";
import { type PluginProject, pluginProjectIdentity } from "../projects.js";
import { trajectoryPlace } from "../spec-trajectory.js";
import type { SpecTab } from "../specs/spec-overview-model.js";
import type { SpecsApi } from "../specs/specs-api.js";
import { renderSpecDetails, type SpecWorkflowView } from "../specs/specs-page.js";
import type { LineGates } from "./factory-line-gates.js";

interface Opening {
  projectId: string;
  specId: string;
  epoch: number | undefined;
  trigger: HTMLButtonElement | undefined;
}

/** Keep the dialog on the line even when an update moves or removes its launching row. */
export function useFactorySpecDialog({
  api,
  projects,
  databaseEpoch,
  revision,
  all,
  factories,
  workflow,
  gates,
}: {
  api: SpecsApi | undefined;
  projects: readonly PluginProject[];
  databaseEpoch: number | undefined;
  revision: number | undefined;
  all: AllProjectTasks | undefined;
  factories: ReadonlyMap<string, Factory> | undefined;
  workflow: SpecWorkflowView | undefined;
  gates: LineGates | undefined;
}) {
  const [opening, setOpening] = useState<Opening>();
  const [choice, onTab] = useState<SpecTab>();
  const [result, setResult] = useState<{ spec: Spec } | { error: string }>();
  const open = (projectId: string, specId: string, trigger?: HTMLButtonElement) => {
    setResult(undefined);
    onTab(undefined);
    setOpening({ projectId, specId, epoch: databaseEpoch, trigger });
  };
  const project = projects.find((entry) => entry.id === opening?.projectId);
  const identity =
    opening && opening.epoch === databaseEpoch
      ? pluginProjectIdentity(project, opening.epoch)
      : undefined;
  const available = !!identity && !!api;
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
            spec.id === opening.specId
              ? { spec }
              : { error: "The requested spec was not returned." },
          );
      },
      (cause: unknown) => {
        if (live)
          setResult({ error: `Could not read the spec. ${errorMessage(cause, "Try again.")}` });
      },
    );
    return () => {
      live = false;
    };
  }, [opening, available, api, revision]);

  if (!opening) return { open, dialog: null };
  const spec = available && result && "spec" in result ? result.spec : undefined;
  const error = !available
    ? "The project or database is no longer available."
    : result && "error" in result
      ? result.error
      : undefined;
  const factory = factories?.get(opening.projectId);
  const task = all?.boards
    .find((board) => board.projectId === opening.projectId)
    ?.tasks.find((entry) => entry.specId === opening.specId);
  const item = factory?.items.find((entry) => entry.specId === opening.specId);
  const dialog = (
    <Modal
      title={spec?.title ?? "Spec"}
      busy={false}
      wide
      closeLabel="Close"
      returnFocus={opening.trigger}
      onClose={() => setOpening(undefined)}
    >
      <div className="specs-details">
        {error ? (
          <ErrorNotice message={error} />
        ) : spec && identity && api ? (
          renderSpecDetails({
            project: identity,
            spec,
            api,
            choice,
            onTab,
            place: trajectoryPlace(spec.steps, task?.status, item),
            specTask: task && { ...task, factoryOn: factory?.enabled ?? false },
            projectFactory: factory,
            deploying: gates?.settings["factory-deploying"],
            workflow,
          })
        ) : (
          <p role="status">Reading the spec…</p>
        )}
      </div>
    </Modal>
  );
  return { open, dialog };
}
