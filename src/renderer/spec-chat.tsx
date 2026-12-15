import type { ChatPage, OrchestrationChat } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { askRelayChat } from "./ask-drawer-model.js";
import { type AskAction, type AskStore, useAskPage } from "./ask-store.js";
import type { SpecChat } from "./plugins/index.js";
import type { ShownSnapshot } from "./shown-view.js";

export type SpecChatContext = Pick<AppPagesProps, "api" | "state"> & {
  /** The Ask drawer, where the one assistant shows. */
  ask?: Pick<AskStore, "setOpen"> | undefined;
};

/** The page a message about spec `specId` in `project` carries; no id before it is created. */
export const specPage = (project: string, specId: string | undefined): ChatPage => ({
  kind: "spec",
  project,
  ...(specId ? { specId } : {}),
});

/** The Ask drawer's label for a spec, or for a new one not created yet. */
export const specPageLabel = (title: string | undefined): string =>
  title ? `Spec: ${title}` : "New spec";

/**
 * Relay takes a request whenever it is connected: a message sent while it works waits in its
 * queue and goes next, so the Specs page never has to wait for another assistant.
 */
export function relayStatus(
  relay: Pick<OrchestrationChat, "run"> | undefined,
): "none" | "ready" | "busy" {
  if (!relay?.run) return "none";
  return relay.run.stopping || relay.run.modeChanging ? "busy" : "ready";
}

/**
 * What the Specs page asks of the one assistant (see `SpecChat`): Relay, in the Ask drawer, told
 * which spec the person is looking at. Its step requests go to Relay with that spec as the page.
 */
export function specChat(context: SpecChatContext, active: boolean): SpecChat {
  const snapshot: Pick<ShownSnapshot, "chats"> | undefined = context.state?.snapshot;
  const relay = askRelayChat(snapshot?.chats ?? []);
  return {
    bar: (project, specId, view) => (
      <SpecAskPage
        key={`${project}:${specId ?? "new"}`}
        project={project}
        specId={specId}
        title={view.title}
        actions={view.actions}
        active={active}
      />
    ),
    status: () => relayStatus(relay),
    async start() {
      context.ask?.setOpen(true);
    },
    async send(project, specId, text) {
      if (!relay?.run || relayStatus(relay) !== "ready")
        throw new Error("Relay is not ready. Try again in a moment.");
      await context.api.orchestrationChatAction({
        type: "send",
        id: relay.run.id,
        text,
        page: specPage(project, specId),
      });
      // The reply shows in the drawer.
      context.ask?.setOpen(true);
    },
  };
}

/** Offers the open spec to the Ask drawer, with the steps only the person may take on it. */
function SpecAskPage({
  project,
  specId,
  title,
  actions,
  active,
}: {
  project: string;
  specId: string | undefined;
  title: string | undefined;
  actions: readonly AskAction[];
  active: boolean;
}) {
  useAskPage({ label: specPageLabel(title), page: specPage(project, specId), actions }, active);
  return null;
}
