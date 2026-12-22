import { AgentMessages } from "./agent-messages.js";
import type { HostChatsPorts } from "./host-chats.js";
import { postToOwner } from "./host-workstreams.js";
import { agentMessageStore } from "./plugins/index.js";

type Ports = Pick<
  HostChatsPorts,
  | "projects"
  | "database"
  | "relay"
  | "mailbox"
  | "closing"
  | "changed"
  | "workstreams"
  | "withProject"
>;

/**
 * Messages between agents (`code60_send`, `code60_reply`) for the connected database: records in
 * its plugin store, posted to the receiver's lasting mailbox. A send opens the project of the
 * workstream it is for. The host calls `requeue` when a project loads, so records whose mail no
 * turn took are posted again.
 */
export function hostAgentMessages(portsOf: () => Ports): AgentMessages {
  return new AgentMessages({
    store: () => {
      const { database } = portsOf();
      if (!database) throw new Error("Connect to a database first");
      return agentMessageStore(database.pluginStore());
    },
    workstreams: () => portsOf().workstreams().active(),
    open: (projectId) => portsOf().withProject(projectId, () => Promise.resolve()),
    workOwner: (workstream, operation) => postToOwner(portsOf().projects, workstream, operation),
    mail: {
      post: (post) => portsOf().mailbox.post(post),
      list: (address) => portsOf().mailbox.list(address),
    },
    relayFree: () => !portsOf().closing() && portsOf().relay.incidentRelayReady(),
    changed: () => portsOf().changed(),
  });
}
