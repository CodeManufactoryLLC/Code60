import {
  type AgentAddress,
  type MailRouteId,
  type MailSenderSpec,
  mailReceiver,
  type OwnerAddress,
  parseOwner,
  systemActor,
} from "../../bridge/index.js";
import {
  agentMessageSender,
  briefSender,
  type PromptSender,
  personActionSender,
  reviewSender,
  scheduleRunSender,
  specChatSender,
  workerUpdatesSender,
  workstreamEventSender,
} from "../../core/index.js";

/** The active template of a prompt, as the call sites read it today. */
export type ActiveTemplate = (promptId: string) => string | undefined;

/**
 * What a route's sender is built with: the prompt's active template, the originating task of
 * worker results, and the stamped sender of a message between agents.
 */
export interface SenderOptions {
  template?: ActiveTemplate;
  taskId?: string | undefined;
  from?: AgentAddress | undefined;
}

/**
 * The `PromptSender` one route's turn is recorded with, built as its call site builds it today.
 * Undefined for a route sent as a person's own request (project review feedback): the deliverer
 * passes it on as `origin: undefined`, as `HostReviews` does, so the chat's own handling of a
 * person's message (schedule notices first, updates resumed) still applies.
 */
export function mailSender(
  route: MailRouteId,
  to: OwnerAddress,
  options: SenderOptions = {},
): PromptSender | undefined {
  return routeSender(route, parseOwner(to).kind, options);
}

/** A kind of conversation, by its owner address's kind. */
type OwnerKind = ReturnType<typeof parseOwner>["kind"];

/** The `PromptSender` of one route's turn in one kind of conversation; throws for none. */
export function routeSender(
  route: MailRouteId,
  kind: OwnerKind,
  options: SenderOptions = {},
): PromptSender | undefined {
  const receiver = mailReceiver(route, kind);
  if (!receiver) throw new Error(`Route ${route} does not go to a ${kind} conversation`);
  return buildSender(receiver.sender, options);
}

function buildSender(
  spec: MailSenderSpec,
  { template, taskId, from }: SenderOptions,
): PromptSender | undefined {
  switch (spec.builder) {
    case "workerUpdatesSender":
      return workerUpdatesSender(
        spec.promptId,
        spec.template ? template?.(spec.promptId) : undefined,
        taskId,
      );
    case "scheduleRunSender":
      return scheduleRunSender();
    case "workstreamEventSender":
      return workstreamEventSender();
    case "personActionSender":
      return personActionSender(
        spec.promptId,
        spec.template ? template?.(spec.promptId) : undefined,
      );
    case "reviewSender":
      return reviewSender(spec.promptId);
    case "briefSender":
      return briefSender(systemActor(spec.from));
    case "specChatSender":
      return specChatSender(spec.kind);
    case "agentMessageSender":
      // The sender is the one Code60 stamped; mail without one was never such a message.
      if (!from) throw new Error("A message between agents needs its stamped sender");
      return agentMessageSender(from, spec.role);
    case "person":
      return undefined;
  }
}
