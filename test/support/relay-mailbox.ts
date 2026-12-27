import { onTestFinished } from "vitest";
import type { ApplicationAgents } from "../../src/application/application-agents.js";
import { HostMailbox } from "../../src/application/host-mailbox.js";
import { RelayService } from "../../src/application/relay-service.js";

type Agents = ConstructorParameters<typeof HostMailbox>[2];

/**
 * Gives Relay, a Custom Assistant or a whole `ApplicationAgents` the lasting mailbox they post
 * their automatic mail to (worker results, schedule runs, briefs, feedback), as
 * the backend wires it: a real `HostMailbox` whose store is the file under `env`'s
 * `XDG_STATE_HOME`. It is closed when the test ends; opening another on the same `env` reads
 * what the first left, as a restart would.
 */
export function attachRelayMailbox(
  relay: ApplicationAgents | RelayService,
  env: Readonly<Record<string, string | undefined>>,
): HostMailbox {
  const agents: Agents = relay instanceof RelayService ? single(relay) : relay;
  const mailbox = new HostMailbox(env, { all: () => [], run: (_project, run) => run() }, agents);
  mailbox.attachReceivers({ workerMessages: undefined as never, workerMail: undefined });
  mailbox.start();
  onTestFinished(() => mailbox.close());
  return mailbox;
}

/** One conversation as the mailbox wiring reaches Relay and the assistants. */
function single(service: RelayService): Agents {
  const address = service.ownerAddress;
  const assistant = address.startsWith("assistant:") ? address.slice("assistant:".length) : "";
  return {
    summaries: () =>
      assistant ? [{ id: assistant, name: "Assistant", archived: false } as never] : [],
    snapshots: () => [],
    mailTarget: async (to) => (to === address ? service : "gone"),
    workerMail: (runId) => service.workerMail(runId),
    attachMail: (hooks) =>
      service.attachMail({
        turnEnded: () => hooks.turnEnded?.(address),
        ...(hooks.worker ? { worker: hooks.worker } : {}),
        ...(hooks.mailbox ? { mailbox: hooks.mailbox } : {}),
        ...(hooks.held ? { held: hooks.held } : {}),
      }),
    mailSpent: (row) => service.mailSpent(row),
  };
}
