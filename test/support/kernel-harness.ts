import { FakeAgents, FakeClock, FakeGit, FakeProcesses, MemoryStore } from "../fakes.js";

/**
 * The injected ports every execution kernel contract test runs against (KB-ARCH-013): fake
 * agents, git, clock, process checks and an in-memory run-record store. Each call returns fresh,
 * unshared fakes so tests hold no common mutable state.
 */
export function kernelHarness() {
  return {
    agents: new FakeAgents(),
    git: new FakeGit(),
    clock: new FakeClock(),
    processes: new FakeProcesses(),
    store: new MemoryStore(),
  };
}
