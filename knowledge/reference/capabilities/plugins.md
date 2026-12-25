---
id: KB-REF-020
title: "Capabilities: Campaigns, Projects and Open with"
domain: reference
kind: reference
status: active
summary: Campaigns with their Work Owner, tasks and files, the Projects page, and opening file tree items in installed apps.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - campaigns
  - projects
  - open-with
  - reference
---

# Capabilities: Campaigns, Projects and Open with

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Campaigns

- ID: `campaigns`
- Status: shipped
- Purpose: A lasting body of work in one project, led by one Work Owner agent the person talks to. It hands the work to the Orchestrator, an assistant each new campaign starts with, which splits it and starts subagents; without one it does this itself. Tasks and files are in a private folder. The person can edit a task or file, message any subagent, and approve, disagree with or ask for changes to a file the Work Owner shows. It or an assistant can have a branch reviewed independently, push it, open and update its pull request, and merge it. The person sets how far agents go without asking and their hours of work per day. When the person returns after four hours or more and something changed, the Work Owner writes a short brief at the top of the campaign. A file in the inbox folder, and a comment, review, failed or passed checks, merge or close on one of its pull requests, start the Work Owner's next turn; an assistant gets those of a pull request it opened. A task can have one owner (the Work Owner, an assistant or a subagent) that claims and releases it, shown to the person; the Work Owner can reassign it. A person can add more assistants to a campaign. Each has a name, instructions, its own lasting chat and, if wanted, a goal it checks on by itself, at once when added unless the person clears that; it reports to the Work Owner, or does the work when its instructions say so. A campaign with nothing going on is under Quiet.
- Access: Activity bar → Campaigns → Create Campaign; each campaign is a card in the Campaigns sidebar with the tabs Chats (its Work Owner and assistants, and its subagents with Show Subagents), Tasks, Workspace, Assistants and Pull Requests; the card's name shows its Home (agents, tasks with their progress, pull requests, and merges per hour and day) in the chat's place, and its arrow collapses the card; Actions → Limits or Catch Me Up; Assistants → New Assistant; its Work Owner → code60_tasks, code60_workspace, code60_ask_person, code60_deliver, code60_review and code60_dispatch_agent with campaignTask; a file in the workspace's inbox folder; Relay → code60_list_campaigns, code60_send and code60_reply
- Prerequisite: git
- Agent access: existing-tools
- Confirmation: Creating, renaming and editing need no confirmation. Delivery past the limit asks first. Archive closes the Work Owner and its assistants and stops their subagents; files, tasks and branches are kept, and the campaign can be opened again.
- Limits: Only a campaign's Work Owner and assistants have these tools; an assistant lacks code60_ask_person, must name a task for each subagent, and cannot message anyone but its Work Owner. Relay, other Custom Assistants, workers and other chats are refused. A check-in is skipped with no model turn while the workspace, the campaign's pull requests, the project's branches and the assistant's subagents are unchanged; the first one after a start always runs. Relay can list the campaigns and message their Work Owners, and Work Owners can message Relay and each other; a message grants no authority, and Relay cannot create, archive or change the limits of a campaign. Subagents work on their own branches and Code60 never merges them into the project folder. Delivery needs the GitHub sign-in and a github.com origin, sends only code60/ branches, and can force a push of one. By default agents may merge without asking; when the person sets a lower limit, actions past it wait for them, one confirmation each. After a restart or a missing answer Code60 reads GitHub before it sends anything again. The daily limit counts all the campaign's agent turns and reviews since local midnight; at the limit no turn starts by itself, and the person is still answered, briefs included. When nothing changed, the last brief is shown with its date; Catch Me Up always asks for a new one. Inboxes are read every 10 seconds and pull requests about once a minute while Code60 runs; what was missed is found at the next start. Other workspace changes start no turn and are named at the Work Owner's next one. Files and comments are information and approve nothing. The prompts folder of the workspace holds what Code60 tells the Work Owner, its assistants and the independent reviewer, and how it asks for a brief and sends an update. Each starts as the built-in text, which is also used while it is missing or empty, and can be changed; Code60 adds back the rule that only the person approves. A file prompts/OPERATING-CONTRACT-OVERRIDE.md replaces the Operating Contract for that Work Owner. A templates folder beside a project's campaign folders gives new campaigns their starting files, and assistants from its assistants folder instead of the Orchestrator. Own Work Owner rules there also leave it out. An agent with a shell could use the person's own GitHub sign-in, so only GitHub's branch protection firmly stops a merge. The workspace is beside the Code60 database, which must be outside the project. An edit based on an older version of a task or file is refused. A task's owner is the agent Code60 knows is calling, never one an argument names. A claim keeps the status and is refused while another agent owns the task; others' updates and marks are saved with a warning. The owner is cleared when the task finishes, and with a note when its agent or the campaign is archived or its subagent's run ends; a resumed one must claim again. At most 1,000 tasks of a campaign are read, with at most 100 steps each. Home counts only the campaign's own pull requests that GitHub says were merged in the last 24 hours, and shows a dash while a merge time is not known.
- Pages: none
- Settings sections: none
- Tools: `code60_send`, `code60_reply`, `code60_list_campaigns`, `code60_tasks`, `code60_workspace`, `code60_ask_person`, `code60_deliver`, `code60_review`

## Projects page

- ID: `project-pages`
- Status: shipped
- Purpose: Read one project's open and merged pull requests with their checks, its open issues, and its chats.
- Access: Sidebar → Projects → choose a project → Pull requests, Issues or Chats
- Prerequisite: database
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Shows one project, the first known until Select Project chooses another; the tab stays as the project changes. Pull requests lists open pull requests, then merged ones newest first. Issues lists open issues. Each title links to GitHub, and both are read only while shown. Chats lists the chats of open projects, and a row opens its chat; one not open offers Open. It changes nothing on GitHub.
- Pages: `projects`
- Settings sections: none
- Tools: none

## Open and Open with

- ID: `open-with`
- Status: shipped
- Purpose: Open a file or folder from a project chat's File Explorer or a campaign's Workspace tab in a program installed on this computer. Right-click a row for Open (its default app) and Open with, which lists the apps the system says can open it, its default first and marked, and ends with Other… to choose any installed app. Ctrl or Command click selects several rows; a right-click on one of them applies to all, and Open with then lists only the apps every item shares. Double-click a file to open it in its default app.
- Access: Chat → Files → Explorer → right-click a row; campaign → Workspace tab → right-click a row
- Prerequisite: runtime
- Agent access: human-only
- Confirmation: Each item must be inside the tree's root (the chat's project folder or worktree, or the campaign's folder), checked without following links, and an app must be one the system lists for every item or one the person picked in the system's chooser. Opening an item that runs as a program (an application, installer or script, judged by the backend from its type and, on macOS and Linux, its execute bits) in its default app, or in itself, first asks in a dialog naming it, with Cancel as the default; nothing opens until Run. So does an app picked in Other… that lies inside the tree's root, and Run then opens the picked app without showing the chooser again. Each failure, a moved or deleted item or an app that could not open it, has its own error toast.
- Limits: Only project chats' File Explorers and campaign Workspace tabs have Open and Open with: Relay and Custom Assistant chats have no row menu, and a double-click there still opens the read-only preview. Open with is offered on macOS (LaunchServices) and Windows (the shell's file associations); Linux has Open only. Other… on Windows shows the system's Open With dialog for each file and is left out when the selection holds a folder. Symbolic links and other trees, such as the folder and database choosers, have no menu. Picked apps are not remembered and default apps are never changed. A failure leaves the tree as it is: nothing is retried or opened in another app. Each item is checked again just before it opens, which narrows but cannot close the race in which it is swapped for a link in between. Items that run as programs: on Windows .exe, .com, .bat, .cmd, .ps1, .msi, .vbs, .js and other program, script, installer and shortcut types; on macOS .app, .command, .sh, .tool, .pkg and other bundle and script types, and any file with an execute bit; on Linux .desktop, .AppImage, .sh and executable files (the full lists are in src/platform/open-with.ts); the lists are best effort. The question guards against mistakes and is not a security boundary: the page's confirmation is trusted, and a page that holds a session can already use the Terminal and agents.
- Pages: none
- Settings sections: none
- Tools: none
