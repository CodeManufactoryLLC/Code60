import { AgentMessages } from "./agent-messages.js";
import { postToOwner } from "./host-campaigns.js";
import type { HostChatsPorts } from "./host-chats.js";
import { agentMessageStore } from "./plugins/index.js";

type Ports = Pick<
  HostChatsPorts,
  | "projects"
  | "database"
  | "relay"
  | "mailbox"
  | "closing"
  | "changed"
  | "campaigns"
  | "withProject"
>;

/**
 * Messages between agents (`code60_send`, `code60_reply`) for the connected database: records in
 * its plugin store, posted to the receiver's lasting mailbox. A send opens the project of the
 * campaign it is for. The host calls `requeue` when a project loads, so records whose mail no
 * turn took are posted again.
 */
export function hostAgentMessages(portsOf: () => Ports): AgentMessages {
  return new AgentMessages({
    store: () => {
      const { database } = portsOf();
      if (!database) throw new Error("Connect to a database first");
      return agentMessageStore(database.pluginStore());
    },
    campaigns: () => portsOf().campaigns().active(),
    open: (projectId) => portsOf().withProject(projectId, () => Promise.resolve()),
    workOwner: (campaign, operation) => postToOwner(portsOf().projects, campaign, operation),
    mail: {
      post: (post) => portsOf().mailbox.post(post),
      list: (address) => portsOf().mailbox.list(address),
    },
    relayFree: () => !portsOf().closing() && portsOf().relay.incidentRelayReady(),
    changed: () => portsOf().changed(),
  });
}
