# Debugger

`src/debugger` owns the pure logic of the Debugger: debug cases built from observations (`debugger.ts`) and the escalation ladder that decides who owns each open case, what happens next and by when (`supervisor.ts`). It moved out of `src/core` in Phase 8 of the execution kernel (`KB-ARCH-013`). Read [ARCHITECTURE.md](../../ARCHITECTURE.md) before changing it.

- Import only `contracts`. `core` never imports this module.
- Stay pure: no clock reads, filesystem, processes or agents. The application's Debugger and Supervisor services perform the steps and feed the results back in.
- Keep the two ladder invariants checked by `ladderViolations`: every open case has one owner, one next action and a time; and a case reaches a person only as a floor item or after Relay asked, ran out of budget, was switched off or could not be reached.
- Never put prompts, paths, commands or error text into case signatures.
