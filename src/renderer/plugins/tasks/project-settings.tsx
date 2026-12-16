import { InlineLoading } from "@carbon/react";
import { useEffect, useState } from "react";
import type { PluginProjectRequest } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, errorMessage } from "../../kit.js";
import type { FactoryApi } from "../factory/factory-api.js";
import {
  ProjectFactory,
  ProjectFactoryWizard,
  projectFactoryView,
} from "../factory/project-factory.js";
import type { PluginProject } from "../projects.js";

/** What the Settings tab knows of the project's Factory. */
export type FactoryShown = "checking" | "detail" | "new" | { error: string };

/** The project's Factory, as its Projects page passes it in. */
export interface ProjectFactoryProps {
  api: FactoryApi;
  onOpenWorkflow?: ((workflowId: string) => void) | undefined;
}

/**
 * A project's Settings tab: its Factory, or New Factory while it has none. Each time the tab is
 * shown it checks which; a check that ends after the tab closed does nothing.
 */
export function ProjectSettings({
  factory,
  identity,
  project,
  open,
  revision,
  onOpenSpec,
}: {
  factory: ProjectFactoryProps;
  identity: PluginProjectRequest;
  project: PluginProject;
  /** Whether the project is open: the Factory only works on an open project. */
  open: boolean;
  /** Changes whenever the Factory or a spec changes, in any window. */
  revision: string;
  /** Opens a spec of the project on the Specs page; absent while the Specs plugin is off. */
  onOpenSpec?: ((specId: string) => void) | undefined;
}) {
  const [shown, setShown] = useState<FactoryShown>("checking");
  const [wizard, setWizard] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the read signal; the page remounts the tab per project.
  useEffect(() => {
    let live = true;
    projectFactoryView(factory.api, identity).then(
      (view) => live && setShown(view),
      (cause: unknown) =>
        live &&
        setShown({ error: `Could not read the Factory. ${errorMessage(cause, "Try again.")}` }),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  return (
    <section className="project-factory" aria-label="Factory">
      <h2>Factory</h2>
      {shown === "checking" && <InlineLoading description="Reading the Factory…" />}
      {typeof shown === "object" && (
        <ErrorNotice
          message={shown.error}
          action={{
            label: "Retry",
            onClick: () => {
              setShown("checking");
              setAttempt((count) => count + 1);
            },
          }}
        />
      )}
      {shown === "new" && (
        <AppButton variant="primary" onClick={() => setWizard(true)}>
          New Factory
        </AppButton>
      )}
      {shown === "detail" && (
        <ProjectFactory
          api={factory.api}
          identity={identity}
          open={open}
          revision={revision}
          onOpenSpec={onOpenSpec}
          onOpenWorkflow={factory.onOpenWorkflow}
        />
      )}
      {wizard && (
        <ProjectFactoryWizard
          api={factory.api}
          identity={identity}
          project={project}
          onCreated={() => {
            setWizard(false);
            setShown("detail");
          }}
          onClose={() => setWizard(false)}
        />
      )}
    </section>
  );
}
