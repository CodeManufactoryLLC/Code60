import { z } from "zod";

z.config({ jitless: true });

/** Most tasks of one workflow worked on at the same time (KB-ARCH-017 section 2.5). */
export const WORKFLOW_PARALLEL_LIMIT = 4;

/**
 * The fields a person may set about the roles of a workflow. The worker always uses the
 * workflow's own provider; the verifier and the coordinator may each use another one.
 * `coordinator` and `maxParallel` apply only to a plan with stages.
 */
export const workflowRoleSettingsShape = <P extends z.ZodType<string>>(provider: P) => ({
  /** The provider of a role; an absent role uses the workflow's provider. */
  agents: z
    .strictObject({ verifier: provider.optional(), coordinator: provider.optional() })
    .optional(),
  /** False runs a plan with stages without a coordinating agent; absent means one takes part. */
  coordinator: z.boolean().optional(),
  /** How many tasks are worked on at the same time; absent means the limit. */
  maxParallel: z.number().int().min(1).max(WORKFLOW_PARALLEL_LIMIT).optional(),
});

export interface WorkflowRoleSettings {
  agents?: { verifier?: string | undefined; coordinator?: string | undefined } | undefined;
  coordinator?: boolean | undefined;
  maxParallel?: number | undefined;
}

/** What the role settings mean for one workflow: only what applies to it, and nothing else. */
export interface WorkflowRolePlan {
  /** The roles that run on a provider other than the workflow's own. */
  agents?: { verifier?: string; coordinator?: string };
  /** Present only for a plan with stages: whether a coordinator takes part. */
  coordinator?: boolean;
  /** Present only for a plan with stages whose limit was set. */
  maxParallel?: number;
}

/**
 * Resolves the role settings for a workflow. A role named with the workflow's own provider is
 * the default, so it is left out. The coordinator and the limit exist only in a plan with
 * stages, and a coordinator that is off has no provider.
 */
export function workflowRolePlan(
  staged: boolean,
  provider: string | undefined,
  settings: WorkflowRoleSettings,
): WorkflowRolePlan {
  const other = (id: string | undefined) => (id !== undefined && id !== provider ? id : undefined);
  const coordinates = staged && settings.coordinator !== false;
  const verifier = other(settings.agents?.verifier);
  const coordinator = coordinates ? other(settings.agents?.coordinator) : undefined;
  return {
    ...(verifier !== undefined || coordinator !== undefined
      ? {
          agents: {
            ...(verifier === undefined ? {} : { verifier }),
            ...(coordinator === undefined ? {} : { coordinator }),
          },
        }
      : {}),
    ...(staged ? { coordinator: coordinates } : {}),
    ...(staged && settings.maxParallel !== undefined ? { maxParallel: settings.maxParallel } : {}),
  };
}

/** The role settings as saved: the same fields, with everything that does not apply removed. */
export function workflowRoleSettings(
  staged: boolean,
  provider: string | undefined,
  settings: WorkflowRoleSettings,
): WorkflowRoleSettings {
  const plan = workflowRolePlan(staged, provider, settings);
  return {
    ...(plan.agents ? { agents: plan.agents } : {}),
    // A coordinator takes part unless it was turned off, so only "off" is worth saving.
    ...(plan.coordinator === false ? { coordinator: false } : {}),
    ...(plan.maxParallel !== undefined && plan.maxParallel !== WORKFLOW_PARALLEL_LIMIT
      ? { maxParallel: plan.maxParallel }
      : {}),
  };
}

/** Every provider a workflow's roles name besides its own, each once. */
export const workflowRoleProviders = (plan: WorkflowRolePlan): string[] => [
  ...new Set([plan.agents?.verifier, plan.agents?.coordinator].filter((id) => id !== undefined)),
];
