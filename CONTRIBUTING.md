# Contributing to Code60

Thanks for helping. You do not need to read the whole rulebook first: the checks below catch most mistakes, and a maintainer will help with the rest.

## Report a problem or suggest an idea

[Open an issue](https://github.com/CodeManufactoryLLC/Code60/issues/new/choose). Pick **Something is broken** or **Suggest an idea**, or write a blank issue if neither fits. Questions are welcome as issues too.

Remove passwords, tokens, private prompts and personal information from anything you paste. Report security problems privately as described in [SECURITY.md](SECURITY.md#52-reporting-a-vulnerability), never in a public issue.

## Find something to work on

- [Good first issues](https://github.com/CodeManufactoryLLC/Code60/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22): small, clear and already decided.
- [Help wanted](https://github.com/CodeManufactoryLLC/Code60/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22): larger work the maintainer would welcome help with.

Comment on the issue before you start, so two people do not do the same work. For anything not labelled, ask in the issue first whether a change is wanted.

## Send a pull request

1. Fork the repository and branch from `main`. Setup is in the [README](README.md#contributing).
2. Make your change, with a test if it changes behavior.
3. Run `npm run check`. It runs the tests and the project rules: architecture boundaries, coverage, documentation links and more. If it passes, you are most of the way there.
4. Open a pull request against `main` and fill in the three short sections.

CI runs the checks again, including on macOS, Linux and Windows. If something fails and the reason is unclear, say so in the pull request and the maintainer will help.

## What to expect

- The maintainer reads every issue and pull request.
- An issue labelled `needs-info` is waiting for an answer from you. If there is no answer for 30 days it is closed; reopen it any time.
- Small, focused pull requests are reviewed fastest.

## Going deeper

Most contributors never need these, but they are the source of truth when a check fails:

- [ARCHITECTURE.md](ARCHITECTURE.md): how the modules fit together.
- [CONSTITUTION.md](CONSTITUTION.md): the rules every change keeps.
- [AGENTS.md](AGENTS.md): instructions for coding agents working in this repository.
