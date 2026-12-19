import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import type { AllProjectTasks, Factory, Spec } from "../../../bridge/index.js";
import { ErrorNotice, Modal } from "../../kit.js";
import { type PluginProject, pluginProjectIdentity } from "../projects.js";
import { trajectoryPlace } from "../spec-trajectory.js";
import type { SpecTab } from "../specs/spec-overview-model.js";
import type { SpecsApi } from "../specs/specs-api.js";
import { renderSpecDetails, type SpecWorkflowView } from "../specs/specs-page.js";
import type { LineGates } from "./factory-line-gates.js";

interface Opening {
  databaseKey: string;
  projectId: string;
  specId: string;
  epoch: number | undefined;
  trigger: HTMLButtonElement | undefined;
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

// Native dialogs make the page inert, but Chromium can still tab into browser controls.
function wrapSpecFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.key !== "Tab" ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return;
  const dialog = event.currentTarget.querySelector("dialog:modal");
  // A nested dialog can bubble events through its React portal.
  if (!dialog || !(event.target instanceof Element) || event.target.closest("dialog") !== dialog)
    return;
  const stops = Array.from(dialog.querySelectorAll<HTMLElement>("*")).filter(
    (control) =>
      control.tabIndex >= 0 &&
      !control.matches(":disabled") &&
      !control.closest("[inert]") &&
      control.checkVisibility({ visibilityProperty: true }),
  );
  const first = stops[0];
  const last = stops.at(-1);
  if (event.target === (event.shiftKey ? first : last) || event.target === dialog) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

function specModal(opening: Opening, close: () => void, title: string, body: ReactNode) {
  return (
    <Modal
      title={title}
      busy={false}
      wide
      closeLabel="Close"
      initialFocus=".cds--modal-close"
      returnFocus={opening.trigger}
      returnFocusFallback={factoryFocusTarget}
      onKeyDown={wrapSpecFocus}
      onClose={close}
    >
      {body}
    </Modal>
  );
}

// Removing a focused detail can leave focus on the body while the dialog stays open.
function focusCloseOnError(content: HTMLDivElement | null) {
  const dialog = content?.closest("dialog:modal");
  if (dialog && (document.activeElement === document.body || document.activeElement === dialog))
    dialog.querySelector<HTMLElement>(".cds--modal-close")?.focus({ preventScroll: true });
}

export function unavailableSpec({ opening, setOpening }: FactorySpecSelection) {
  return (
    opening &&
    specModal(
      opening,
      () => setOpening(undefined),
      "Spec",
      <div ref={focusCloseOnError}>
        <ErrorNotice message="Could not read the spec. The project or database is no longer available." />
      </div>,
    )
  );
}

/** Keep the dialog on the line even when an update moves or removes its launching row. */
export function useFactorySpecDialog({
  selection,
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
  const open = (projectId: string, specId: string, trigger?: HTMLButtonElement) => {
    setResult(undefined);
    onTab(undefined);
    setOpening({ databaseKey, projectId, specId, epoch: databaseEpoch, trigger });
  };
  const project = projects.find((entry) => entry.id === opening?.projectId);
  const identity =
    opening && opening.databaseKey === databaseKey && opening.epoch === databaseEpoch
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
  }, [opening, available, api, revision]);

  if (!opening) return { open, dialog: null };
  if (!identity || !api) return { open, dialog: unavailableSpec(selection) };
  const spec = result && "spec" in result ? result.spec : undefined;
  const error = result && "error" in result ? result.error : undefined;
  const factory = factories?.get(opening.projectId);
  const task = all?.boards
    .find((board) => board.projectId === opening.projectId)
    ?.tasks.find((entry) => entry.specId === opening.specId);
  const item = factory?.items.find((entry) => entry.specId === opening.specId);
  const dialog = specModal(
    opening,
    close,
    spec?.title ?? "Spec",
    <div className="specs-details" ref={error ? focusCloseOnError : undefined}>
      {error ? (
        <ErrorNotice message={error} />
      ) : spec ? (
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
    </div>,
  );
  return { open, dialog };
}
