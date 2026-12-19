---
id: KB-REF-017
title: "FAQ: Accessibility, Architecture, and Support"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on accessibility support, programming languages, troubleshooting with the Debugger, quiet or waiting workers, bug reports, security disclosures, and feature requests.
updated: 2026-12-18
code_refs:
  - src/renderer/app.tsx
  - src/renderer/debugger.tsx
  - src/contracts/debugger.ts
  - src/application/worker-stall.ts
  - package.json
related:
  - KB-ARCH-001
  - KB-REF-012
tags:
  - faq
  - accessibility
  - support
---

# FAQ: Accessibility, Architecture, and Support

> **Applies to:** Code60 `v1.0.0-alpha.24` · **Last update:** `2026-12-18`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Accessibility

### Is Code60 accessible?

Code60 includes broad keyboard, screen-reader, contrast, and motion accessibility support, though formal accessibility certification remains future work on the [Code60 roadmap](https://github.com/CodeManufactoryLLC/code60/issues/79).

- **Keyboard and focus:** Code60 uses IBM Carbon Design System components and includes a **Skip to main content** link. Menus, tables, trees, dialogs, the command palette (`Cmd+Shift+P` or `Ctrl+Shift+P`) and the Ask drawer (`Cmd+K` or `Ctrl+K`) support full keyboard navigation. Closing overlays restores focus to the trigger control.
- **Custom shortcuts:** **Settings → Keyboard Shortcuts** changes, removes, or resets any app shortcut and imports or exports them as JSON. `Mod+/` or `?` lists every shortcut, and `Mod` means `Cmd` on macOS and `Ctrl` elsewhere.
- **Screen readers and status cues:** Controls include accessible labels, Accessible Rich Internet Applications (ARIA) states, and polite or alert status announcements. Status indicators include text labels alongside color.
- **Themes, text, and system preferences:** **Settings → Appearance** offers **Light**, **Dark**, and **System** themes, a customizable accent color, and optional signal colors. **Settings → Text** adjusts the interface text size. The interface also respects operating-system `forced-colors` (high-contrast) and `prefers-reduced-motion` settings by switching to system colors and turning off animations.
- **Factory page look:** **Settings → Appearance → Factory page** sets the wallpaper, background transparency, glass blur and glass opacity. With `prefers-reduced-transparency`, the glass turns solid.
- **Navigation sidebar:** In a window 1056 pixels or wider, the sidebar stays beside the page. **Hide sidebar**, next to Back and Forward, hides or shows it.
- **Current compliance status:** Code60 makes no formal Web Content Accessibility Guidelines (WCAG) compliance claim today. Full accessibility readiness sits under the `v0.12.0` milestone in the [Code60 roadmap](https://github.com/CodeManufactoryLLC/code60/issues/79).

## Architecture and Development

### What programming language does Code60 use?

Code60 uses **TypeScript** for both Code60 Gateway (its local Node.js 24 backend) and its React browser interface.

- **Application code:** Core logic, gateway services, management commands, and the React user interface use TypeScript (`.ts`, `.tsx`, and `.mts`).
- **Styling and markup:** The browser interface uses Cascading Style Sheets (CSS), Sass (`SCSS`), and HyperText Markup Language (HTML) with IBM Carbon Design System styles.
- **Tooling and packaging:** Build, validation, and distribution scripts use JavaScript modules (`.mjs`) running on Node.js 24.

## Support and Feedback

### What should I do when something in Code60 stops working?

Open **System → Debugger** first. Its **Problems** table lists every case, including cases that ended. Each row shows the problem, the check that found it, and the current owner of the case.

- **Escalation order:** Code60 repairs the problems its catalog covers. It hands other problems to **Relay**, and only problems that neither can fix reach a person.
- **Repairs by Code60:** Each repair runs one Maintenance action. Code60 tries at most three times per case per hour and waits 2 minutes, then 10 minutes, between tries.
- **Briefs to Relay:** **Relay** gets at most two short briefs per case and 12 a day, and only while it is idle. A case waits 2 hours for a busy **Relay**. Sign-ins always go to a person.
- **Automatic repairs:** **Hand unrepaired problems to Relay** turns Relay briefs on or off. With **Retry failed work** on, **Relay** may rerun a job that failed, queue a spec again, or install a missing provider. Other Debugger and **Maintenance** switches turn each kind of repair on or off.
- **Sources of cases:** Health Check and Maintenance findings open cases. Scheduled Jobs, Workflows, and agent runs that fail also open cases.
- **Case details and actions:** Filters show **Waiting on you**, **In progress**, or **Resolved**. A case shows its fix, runbook, and timeline, and its menu offers **Check again**, **Ask Relay**, **Repair now**, and **Close case**.
- **Health Check rows:** The **Debug** action on a failing row opens the matching Debugger case.

If the problem continues, report a bug as the next answer describes.

### What happens when a worker goes quiet or waits for me?

Code60 watches every worker in the middle of a turn, in project chats and in **Relay**. It tells the worker's orchestrator once per turn for each kind of stall.

- **Silent worker:** After 10 minutes with no event, the orchestrator hears that the worker may be making no progress or running one long command. It can read the worker, message it, or cancel the turn.
- **Waiting on a person:** After a permission request waits 5 minutes, the orchestrator hears that only a person can answer it.
- **Sessions page:** The **Attention** column shows **Needs you, N min** or **Quiet for N min**. By default the table lists those workers first.

### How do I report a bug?

Search existing issues first, then open the **Bug report** form on [GitHub Issues](https://github.com/CodeManufactoryLLC/code60/issues/new/choose).

- **Details to include:** Include the Code60 version or commit SHA, operating system, architecture, actual versus target behavior, and minimal reproduction steps.
- **Privacy checks:** Remove credentials, private prompts, repository content, and personal data from logs and screenshots before posting. Never attach whole run directories, raw transcripts, or private MCP journals and backups.
- **MCP reports:** For MCP problems, review and copy the opt-in safe troubleshooting report under **Settings → MCP Servers**.

### How do I report a security vulnerability?

Email **[support@code60.dev](mailto:support@code60.dev)** privately. Do not open a public issue or publish exploit details before coordinating disclosure.

- **Details to include:** Share the Code60 version, platform, reproduction steps, potential impact, and a minimal example without credentials, private prompts, or sensitive data. Only the latest release receives security fixes.
- **Response target:** Maintainers aim to acknowledge reports within five business days before reviewing and coordinating fixes. That five-day window is a response target and does not guarantee a fix date. See [Reporting a vulnerability](../../../SECURITY.md#52-reporting-a-vulnerability).

### How do I request a feature?

Search existing issues first, then open the **Feature request** form on [GitHub Issues](https://github.com/CodeManufactoryLLC/code60/issues/new/choose).

- **Focus on the problem:** Describe the user problem before suggesting an implementation. Include the target behavior, observable acceptance criteria (such as error states and accessibility), and scope boundaries.
- **Review and other forms:** Maintainers check proposals against [ARCHITECTURE.md](../../../ARCHITECTURE.md) and [CONSTITUTION.md](../../../CONSTITUTION.md) before scheduling work. Use the **Maintenance** form for tooling, documentation, dependency, or refactoring proposals.
