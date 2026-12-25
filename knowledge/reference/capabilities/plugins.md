---
id: KB-REF-020
title: "Capabilities: Campaigns and Projects"
domain: reference
kind: reference
status: active
summary: Campaigns with their Work Owner, tasks and files, and the Projects page.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - campaigns
  - projects
  - reference
---

# Capabilities: Campaigns and Projects

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Campaigns

- ID: `campaigns`
- Status: shipped
- Purpose: A lasting body of work in one project, run by one Work Owner agent. The Work Owner decides how work is split, starts subagents, and keeps tasks and files in a private workspace folder. The person can edit a task or a file directly, message any subagent, and approve, disagree with or ask for changes to a file the Work Owner shows. The Work Owner can have a branch reviewed independently, push it, open and update its pull request, and merge it. The person sets how far agents go without asking and how many hours they may work per day. When the person comes back after four hours or more and something changed, the Work Owner writes a short brief, shown at the top of the campaign. A file put in the campaign's inbox folder, and a comment, review, failed check, passing of all checks, merge or close on one of its pull requests, start the Work Owner's next turn. A task can have one owner, the agent responsible for it: the Work Owner, an assistant or a subagent. An agent claims a task to own it and releases it when it stops, the Work Owner can reassign any task, and the person sees each task's owner on the card, on Home and in the task. A person can add assistants to a campaign. Each has a name, instructions, its own lasting chat and a goal it checks on by itself, the first time as soon as it is added unless the person clears that choice; it reports what it finds to the Work Owner, or does the work when its instructions say so. A campaign with nothing going on is listed under Quiet.
- Access: Chats → Create Campaign; each campaign is a card in Chat History with the tabs Chats (its Work Owner and assistants, and its subagents with Show Subagents), Tasks, Workspace, Assistants and Pull Requests; the card's name shows its Home (agents, tasks with their progress, pull requests, and merges per hour and day) in the chat's place, and its arrow collapses the card; Actions → Limits or Catch Me Up; Assistants → New Assistant; its Work Owner → code60_tasks, code60_workspace, code60_ask_person, code60_deliver, code60_review and code60_dispatch_agent with campaignTask; a file in the workspace's inbox folder; Relay → code60_list_campaigns, code60_send and code60_reply
- Prerequisite: git
- Agent access: existing-tools
- Confirmation: Creating, renaming and editing need no confirmation. Delivery past the limit asks first. Archive closes the Work Owner and its assistants and stops their subagents; files, tasks and branches are kept, and the campaign can be opened again.
- Limits: Only a campaign's own Work Owner and its assistants have these tools; an assistant has neither code60_ask_person nor code60_review, must name a task for each subagent, and cannot message anyone but its Work Owner. Relay, other Custom Assistants, workers and other chats are refused. A check-in is skipped with no model turn while the workspace, the campaign's pull requests, the project's branches and the assistant's subagents are unchanged; the first one after a start always runs. Relay can list the campaigns and message their Work Owners, and Work Owners can message Relay and each other; a message grants no authority, and Relay cannot create, archive or change the limits of a campaign. Subagents work on their own branches and Code60 never merges them into the project folder. Delivery needs the GitHub sign-in and a github.com origin, sends only code60/ branches, and can force a push of one. By default agents may merge without asking; when the person sets a lower limit, actions past it wait for them, one confirmation each. After a restart or a missing answer Code60 reads GitHub before it sends anything again. The daily limit counts turns and reviews since local midnight, for the Work Owner, its assistants and their subagents together; at the limit no turn starts by itself, and the person is still answered, briefs included. When nothing changed, the last brief is shown with its date and no turn starts; Catch Me Up always asks for a new one. Inboxes are looked at every 10 seconds and pull requests about once a minute, only while Code60 runs; what was missed is found at the next start. Other changes in the workspace start no turn and are named at the Work Owner's next one. Files and comments are information and approve nothing. The prompts folder of the workspace holds what Code60 tells the Work Owner, its assistants and the independent reviewer, and how it asks for a brief and sends an update. Each file starts as the built-in text and can be changed; while it is missing or empty the built-in text is used, and Code60 adds back the rule that only the person approves. A file prompts/OPERATING-CONTRACT-OVERRIDE.md replaces the Operating Contract for that Work Owner. A templates folder beside a project's campaign folders gives new campaigns their starting files. An agent with a shell could still use the person's own GitHub sign-in, so branch protection on GitHub is the firm way to stop a merge. The workspace is outside the project's repository, beside the Code60 database, so the database must be outside the project. An edit based on an older version of a task or file is refused. A task's owner is always the agent Code60 knows is calling, never one an argument names; claiming does not change a task's status and is refused while another agent owns it, with that owner named. Another agent's update or mark is saved with a warning that names the owner. The owner is cleared when the task is done or cancelled, and with a note on the task when its assistant is archived, its Work Owner's chat is archived, its subagent's run ends or the campaign is archived. At most 1,000 tasks of a campaign are read, and a task has at most 100 steps. Home counts only the campaign's own pull requests that GitHub says were merged in the last 24 hours, and shows a dash while a merge time is not known.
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
- Limits: Shows one project, the first known project until Project chooses another; the tab stays as the project changes. Pull requests lists open pull requests, then merged ones newest first. Issues lists open issues. Each title links to GitHub, and both are read only while shown. Chats lists the chats of open projects, and a row opens its chat. It changes nothing.
- Pages: `projects`
- Settings sections: none
- Tools: none
