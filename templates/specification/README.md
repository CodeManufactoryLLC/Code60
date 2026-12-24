# How to read this specification

This folder describes one feature or change. It says why the work matters and what the finished system must do. It does not say how to build it.

## Folder layout

```text
<spec-folder>/
  README.md            Required. This guide.
  INTENT.md            Required. Why the work matters.
  REQUIREMENTS.md      Required. What the system must do, in EARS format.
  supplemental/        Optional. Supporting material.
    INDEX.md           Lists the supplemental files and their purpose.
    PERSONAS.md        The people who use the feature.
    USER-STORIES.md    User stories with acceptance criteria.
    TERMINOLOGY.md     Definitions of non-obvious terms.
    REFERENCES.md      Helpful sources.
    attachments/       Other supporting documents.
      INDEX.md         Lists each attachment.
```

`README.md`, `INTENT.md` and `REQUIREMENTS.md` are required in every specification. The `supplemental/` folder is optional: a specification may include all of it, part of it, or none of it. If a supplemental file is missing, it was not needed.

## Reading order

1. **INTENT.md** first. It gives the goal in one to three short statements. Every requirement should serve this intent.
2. **REQUIREMENTS.md** next. It is the authoritative list of what the system must do. If another file disagrees with it, the requirements win.
3. **supplemental/** as needed. Start at `supplemental/INDEX.md` to see what is there. Use these files to understand the people, terms and sources behind the requirements.

## How to read EARS requirements

Requirements use EARS (Easy Approach to Requirements Syntax). Each requirement is one sentence that follows a fixed pattern, so its trigger and its expected response are easy to find.

| Pattern | Form | Use it for |
| --- | --- | --- |
| Ubiquitous | The `<system>` shall `<response>`. | Something that is always true. |
| Event-driven | When `<trigger>`, the `<system>` shall `<response>`. | A response to an event. |
| State-driven | While `<state>`, the `<system>` shall `<response>`. | Behaviour that holds during a state. |
| Unwanted behaviour | If `<condition>`, then the `<system>` shall `<response>`. | Errors, failures and other unwanted situations. |
| Optional feature | Where `<feature is included>`, the `<system>` shall `<response>`. | Behaviour that applies only when a feature is present. |
| Complex | A combination, for example: While `<state>`, when `<trigger>`, the `<system>` shall `<response>`. | Behaviour that needs more than one condition. |

Read "shall" as a firm obligation. Each requirement should be testable on its own.

## Requirement IDs

Each requirement has an ID such as `REQ-001`, numbered in order.

- IDs are stable. Once assigned, an ID always refers to the same requirement, even if its wording is refined.
- IDs are never reused. If a requirement is removed, its ID is retired (mark it as removed rather than deleting the row), and new requirements take the next unused number.
- Other files, tests, issues and pull requests refer to requirements by ID.

## Tracing stories and acceptance criteria

When `supplemental/USER-STORIES.md` is present:

- Each user story has its own ID, such as `US-001`, and names the persona it serves from `supplemental/PERSONAS.md`.
- Each story lists the requirement IDs it relates to. A story explains the need in human terms; the linked requirements state what the system must do.
- Each story has acceptance criteria in Given/When/Then form. Each criterion shows one way to confirm that the linked requirements are met.
- Attachments in `supplemental/attachments/` also list the requirement or story IDs they support.

To check coverage, follow the IDs: every requirement should serve the intent, and every story should link to at least one requirement.
