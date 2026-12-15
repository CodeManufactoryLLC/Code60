import { useEffect, useRef, useState } from "react";
import type { WorkflowSpec } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";

/** What the Workflows page asks of Specs: which spec a workflow builds, and how to open it. */
export interface WorkflowSpecs {
  /** The spec the workflow builds, or null; throws when it cannot tell. */
  find(workflowId: string): Promise<WorkflowSpec>;
  open(projectId: string, specId: string): void;
}

/**
 * Open spec for a workflow that builds a spec: the Factory's build of it, or a run of its plan.
 * Shows nothing for any other workflow, or while the answer is not known.
 */
export function WorkflowSpecLink({
  workflowId,
  specs,
}: {
  workflowId: string;
  specs: WorkflowSpecs;
}) {
  const [found, setFound] = useState<{ workflowId: string; spec: NonNullable<WorkflowSpec> }>();
  // The page passes a new port each render; the lookup runs once per workflow.
  const port = useRef(specs);
  port.current = specs;
  useEffect(() => {
    let live = true;
    port.current.find(workflowId).then(
      (spec) => {
        if (live && spec) setFound({ workflowId, spec });
      },
      // A workflow whose spec cannot be read simply has no link.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [workflowId]);
  if (found?.workflowId !== workflowId) return null;
  return (
    <AppButton variant="quiet" onClick={() => specs.open(found.spec.projectId, found.spec.specId)}>
      Open spec
    </AppButton>
  );
}
