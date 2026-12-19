# Debugger

`src/debugger` owns the pure logic of the Debugger: debug cases built from observations (`debugger.ts`) and the escalation ladder that decides who owns each open case, what happens next and by when (`supervisor.ts`). It moved out of `src/core` in Phase 8 of the execution kernel. Read [ARCHITECTURE.md](../../ARCHITECTURE.md) before changing it.

- Import only `contracts`. `core` never imports this module.
- Stay pure: no clock reads, filesystem, processes or agents. The application's Debugger and Supervisor services perform the steps and feed the results back in.
- Keep the two ladder invariants checked by `ladderViolations`: every open case has one owner, one next action and a time; and a case reaches a person only as a floor item or after Relay asked, ran out of budget, was switched off or could not be reached.
- A Factory spec's waiting question or Needs attention stop goes to its Work Owner first. The application opens its `factory_waiting` or `factory_attention` case only once the escalation's holder is Relay or the person (`src/application/incident-sources.ts`), so the ladder never briefs Relay beside the Work Owner; a case the person holds after that chain carries the reason `owner_chain`.
- Never put prompts, paths, commands or error text into case signatures.
