import { samePath } from "../platform/index.js";
import { AgentMessages } from "./agent-messages.js";
import type { HostChatsPorts } from "./host-chats.js";
import { agentMessageStore, specStore } from "./plugins/index.js";
import type { SpecChats } from "./spec-chats.js";

type Ports = Pick<
  HostChatsPorts,
  "projects" | "database" | "relay" | "mailbox" | "closing" | "changed"
>;

/**
 * Messages between agents (`code60_send`, `code60_reply`) for the connected database: records in
 * its plugin store, posted to the receiver's lasting mailbox, a Work Owner opened first in the
 * scope of its own open project. The host calls `requeue` when a project loads, so records whose
 * mail no turn took are posted again.
 */
export function hostAgentMessages(specChats: SpecChats, portsOf: () => Ports): AgentMessages {
  const database = () => {
    const connected = portsOf().database;
    if (!connected) throw new Error("Connect to a database first");
    return connected;
  };
  /** The folder the database knows the project at `folder` by. */
  const known = async (folder: string) => {
    for (const entry of database().all())
      if (await samePath(entry.path, folder).catch(() => false)) return entry.path;
    return undefined;
  };
  return new AgentMessages({
    store: () => agentMessageStore(database().pluginStore()),
    project: known,
    specExists: (project, specId) => {
      try {
        specStore(database().pluginStore()).get(project, specId);
        return true;
      } catch {
        return false;
      }
    },
    specChats: async (project, operation) => {
      const { projects } = portsOf();
      const path = await known(project);
      const owner = path === undefined ? undefined : projects.find(path);
      if (!owner?.state.workspace) return undefined;
      return projects.run(owner, () => operation(specChats));
    },
    mail: {
      post: (post) => portsOf().mailbox.post(post),
      list: (address) => portsOf().mailbox.list(address),
    },
    relayFree: () => !portsOf().closing() && portsOf().relay.incidentRelayReady(),
    changed: () => portsOf().changed(),
  });
}
