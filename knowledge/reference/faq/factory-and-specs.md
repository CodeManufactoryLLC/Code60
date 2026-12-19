---
id: KB-REF-025
title: "FAQ: Factory, Specs, and Work Owners"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Factory builds, line gates and backpressure, Relay's part in the Factory, and each spec's Work Owner.
updated: 2026-12-19
code_refs:
  - src/application/plugins/factory/host.ts
  - src/contracts/plugins/factory.ts
  - src/contracts/plugins/factory-line.ts
  - src/application/spec-chats.ts
related:
  - KB-REF-010
  - KB-REF-016
tags:
  - faq
  - factory
  - specs
---

# FAQ: Factory, Specs, and Work Owners

> **Applies to:** Code60 `v1.0.0-alpha.23` · **Last update:** `2026-12-18`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Factory Builds

### Where does a Factory build start, and how can I watch it?

Each build fetches the tip of the project's base branch from GitHub and starts from that commit. It works on its own `code60/factory-<workflow id>` branch, so a spec can build again.

- **GitHub out of reach:** The spec waits in Queued with a note, and Code60 tries again every 30 seconds. The wait uses none of the spec's builds.
- **Provider:** A build uses the provider a person picks at **Add to Factory queue**, else the Factory's **Build with** setting, else Code60's default provider. The spec's card names it.
- **Several builds:** A project builds up to **Builds at once** specs at a time, each in its own worktree. Their pull requests merge one at a time, in the order they passed Deploying's gate.
- **Base updates:** Before a merge, the Factory merges the base branch into the build when GitHub reports a conflict or another spec merged first. A repair task resolves any conflicts, and the reviewer reads the result again. After 3 updates with conflicts, or 10 without, the Factory asks a person.
- **A build that stops moving:** The Factory stops a build that it loses track of for 5 minutes, and moves its spec to **Needs attention**. It does the same when nothing changes for the Factory's time limit plus 15 minutes.
- **Watch:** From Building to Done, a spec on the Factory line shows **Watch**. It opens the build's workflow, and while the spec is In review, the reviewer's text as it arrives.

### Who moves a spec from one Factory stage to the next?

Each of the line's ten stages has one gate, which every project shares. A gate decides who moves a spec into its stage.

- **Human or System:** The icon at the upper right of a stage card opens its gate. A **Human** gate waits for a person to press play. A **System** gate moves one spec every 1 to 1,440 minutes, 5 by default, starting with the spec that waited longest.
- **Defaults:** A person writes, approves, queues and merges each spec, and the system builds, reviews and finishes it. Intent's gate always stays a person's. Building's gate replaces **Minutes between builds**, and Deploying's gate replaces **Merge pull requests without asking**.
- **Backpressure:** A separate switch sets the most specs a stage may hold, from 1 to 999. A **System** gate never moves a spec past that limit, and a person who does so sees a warning first.
- **Writing steps:** A **System** gate on Requirements, Design or Plan asks the spec's **Work Owner** to write the next step, in its next free turn. It asks once for each change to the spec, and until the spec changes, its card says **Waits for a change**.
- **People only:** Only a person saves the gates or lets a spec through a **Human** gate.

### Can Relay run the Factory?

Yes. **Relay** answers for each spec from its approval to its merge, and needs no switch or confirmation for each step.

- **Relay's actions:** It reads a project's Factory line and approves a spec when all of its steps have text. It also uses **Queue**, **Continue**, **Back to Ready** and **Pull now**. When you ask for a provider, it queues the spec with that provider.
- **Work Owners:** **Relay** works through each spec's Work Owner. It uses its Factory tools itself only when a Work Owner cannot go on.
- **Questions:** A build's question goes to the spec's Work Owner first. The **Debugger** wakes **Relay** to answer it only after the Work Owner's turn ends. See [Who gets a build's question?](#who-gets-a-builds-question)
- **Checks:** Each action names the spec revision that Relay read. Code60 refuses it when the spec changes in the meantime. The spec's note says when Relay acted.
- **People only:** A person turns a Factory on or off and changes its settings, limits and gates. Custom Assistants and project chats get none of these tools.

### How is a Factory step that stopped answered?

The question goes to the spec's Work Owner, or to **Relay**, which answers it with a choice or asks you in its chat.

- **Choices:** Repair or take the step again, leave it for you, or move back to Ready.
- **Note:** An optional note goes to the repair as guidance.
- **Text answers:** A text answer alone takes the first choice, and the text becomes its note. A question saved before choices existed still takes text, and the step is taken again.
- **Status:** Until the Factory takes the step, the workflow shows **Handed back to the Factory** with the choice.

## Work Owners

### What is a spec's Work Owner?

A spec's Work Owner is the one project chat that follows the spec from its first step to its merge. It writes the spec with you and makes the decisions of the spec's Factory build.

- **Build decisions:** The build asks the spec's Work Owner to brief stages, answer worker questions, check stages, and decide on task failures and limits. With no answer within 10 minutes, the build takes the default answer. The build resolves merge conflicts on its own.
- **Factory notes:** The Work Owner hears when its spec moves on the line, for example to a pull request, a review or a merge. At **Done** the Work Owner closes as read-only history, and **Needs attention** opens it again.
- **Where to find it:** On a spec's page, and on the workflow that builds it, the Ask drawer shows the spec's Work Owner. Its menu switches to **Relay** or another Work Owner, and **Start Work Owner** starts one for a spec without one.
- **Spec work:** Writing a step, **Edit** and **Generate full spec** on the Specs page go to the spec's Work Owner. **New chat** for a spec with a Work Owner opens that Work Owner.

### Who gets a build's question?

One holder at a time gets it: the spec's Work Owner first, then **Relay**, then you. A stop in **Needs attention** follows the same order.

- **Work Owner:** It has 10 minutes to answer the question or to ask you in its chat.
- **Relay:** The question moves to **Relay** after those 10 minutes. It moves at once when the Work Owner cannot be reached. That is so when its chat is gone, its project is not open, you stopped it, or its message is refused.
- **You:** **Relay** has 20 minutes. After that, or when **Relay** cannot be reached, the question's alert appears in your **Inbox**.
- **Never two at once:** The **Debugger** opens no case for **Relay** while the Work Owner holds the question. The spec's card on the Factory line names who holds it now.
