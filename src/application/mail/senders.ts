import {
  type MailRouteId,
  type MailSenderSpec,
  mailReceiver,
  type OwnerAddress,
  parseOwner,
  systemActor,
} from "../../bridge/index.js";
import {
  briefSender,
  type PromptSender,
  personActionSender,
  reviewSender,
  scheduleRunSender,
  specChatSender,
  workerUpdatesSender,
} from "../../core/index.js";

/** The active template of a prompt, as the call sites read it today. */
export type ActiveTemplate = (promptId: string) => string | undefined;

/**
 * The `PromptSender` one route's turn is recorded with, built as its call site builds it today.
 * Undefined for a route sent as a person's own request (project review feedback): the deliverer
 * passes it on as `origin: undefined`, as `HostReviews` does, so the chat's own handling of a
 * person's message (schedule notices first, updates resumed) still applies.
 */
export function mailSender(
  route: MailRouteId,
  to: OwnerAddress,
  options: { template?: ActiveTemplate; taskId?: string | undefined } = {},
): PromptSender | undefined {
  return routeSender(route, parseOwner(to).kind, options);
}

/** A kind of conversation, by its owner address's kind. */
type OwnerKind = ReturnType<typeof parseOwner>["kind"];

/** The `PromptSender` of one route's turn in one kind of conversation; throws for none. */
export function routeSender(
  route: MailRouteId,
  kind: OwnerKind,
  options: { template?: ActiveTemplate; taskId?: string | undefined } = {},
): PromptSender | undefined {
  const receiver = mailReceiver(route, kind);
  if (!receiver) throw new Error(`Route ${route} does not go to a ${kind} conversation`);
  return buildSender(receiver.sender, options);
}

function buildSender(
  spec: MailSenderSpec,
  { template, taskId }: { template?: ActiveTemplate; taskId?: string | undefined },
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
    case "person":
      return undefined;
  }
}
