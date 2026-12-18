import {
  type ApplicationClient,
  type ChatPage,
  type KnownProject,
  loadedProjects,
  type OrchestrationChat,
} from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { askRelayChat, askSpecChat } from "./ask-drawer-model.js";
import { type AskStore, useAskPage } from "./ask-store.js";
import type { SpecChat } from "./plugins/index.js";
import type { ShownSnapshot } from "./shown-view.js";

export type SpecChatContext = Pick<AppPagesProps, "api" | "state"> & {
  /** The Ask drawer, where the spec's Work Owner and Relay show. */
  ask?: Pick<AskStore, "setOpen" | "choose"> | undefined;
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
 * Whether a spec's Work Owner can take a request now: none while it has no live session or was
 * closed when its spec merged, busy while it changes. A message sent while it works waits in its
 * queue.
 */
export const specChatStatus = (chat: OrchestrationChat | undefined): "none" | "ready" | "busy" =>
  chat && !chat.archived ? relayStatus(chat) : "none";

/**
 * Starts the Work Owner of spec `specId` in the project at folder `project`, or opens the one it
 * has. A Work Owner lives in its project's runtime, so a project that is not loaded is opened
 * first: no project is active, and a spec may be open on its page while its project is closed.
 */
export async function startSpecChat(
  api: Pick<ApplicationClient, "openProject" | "orchestrationChatAction">,
  snapshot: { knownProjects?: KnownProject[] | undefined; databaseEpoch?: number | undefined },
  project: string,
  specId: string,
): Promise<void> {
  const loaded = loadedProjects(snapshot).find((entry) => entry.path === project)?.id;
  const projectId = loaded ?? (await api.openProject(project, snapshot.databaseEpoch));
  // A spec has one Work Owner: this opens the one it has, or starts it.
  await api.orchestrationChatAction({ type: "new", projectId, spec: { id: specId } });
}

/**
 * What the Specs page asks of its chats (see `SpecChat`), in the Ask drawer: a saved spec's Work
 * Owner, which writes the spec, runs its build and answers for it until it merges; Relay, told
 * which page the person is on, for a spec not yet created.
 */
export function specChat(context: SpecChatContext, active: boolean): SpecChat {
  const snapshot: Pick<ShownSnapshot, "chats" | "knownProjects" | "databaseEpoch"> | undefined =
    context.state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const relay = askRelayChat(chats);
  const own = (specId: string | undefined) => (specId ? askSpecChat(chats, specId) : undefined);
  /** Shows the drawer on the page's own chat. */
  const show = () => {
    context.ask?.choose(undefined);
    context.ask?.setOpen(true);
  };
  return {
    bar: (project, specId, view) => (
      <SpecAskPage
        key={`${project}:${specId ?? "new"}`}
        project={project}
        specId={specId}
        title={view.title}
        active={active}
      />
    ),
    status: (_project, specId) => (specId ? specChatStatus(own(specId)) : relayStatus(relay)),
    async start(project, specId) {
      if (specId && specChatStatus(own(specId)) === "none")
        await startSpecChat(context.api, snapshot ?? {}, project, specId);
      show();
    },
    async send(project, specId, text) {
      if (specId) {
        const chat = own(specId);
        if (!chat?.run || specChatStatus(chat) !== "ready")
          throw new Error("The spec's Work Owner is not ready.");
        await context.api.orchestrationChatAction({ type: "send", id: chat.run.id, text });
      } else {
        if (!relay?.run || relayStatus(relay) !== "ready") throw new Error("Relay is not ready.");
        await context.api.orchestrationChatAction({
          type: "send",
          id: relay.run.id,
          text,
          page: specPage(project, specId),
        });
      }
      // The reply shows in the drawer.
      show();
    },
  };
}

/** Offers the open spec to the Ask drawer, which shows the spec's Work Owner for it. */
function SpecAskPage({
  project,
  specId,
  title,
  active,
}: {
  project: string;
  specId: string | undefined;
  title: string | undefined;
  active: boolean;
}) {
  useAskPage({ label: specPageLabel(title), page: specPage(project, specId) }, active);
  return null;
}
