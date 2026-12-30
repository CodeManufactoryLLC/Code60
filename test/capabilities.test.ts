import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  APPLICATION_CAPABILITIES,
  ASSISTANT_TOOLS,
  BUILTIN_COMMANDS,
  CAMPAIGN_RULE_TOOLS,
  CAMPAIGN_TOOLS,
  CAPABILITY_CATEGORIES,
  capabilityDocuments,
  capabilityReference,
  isKnowledgeTool,
  MCP_KNOWLEDGE_TOOL_DEFINITIONS,
  MCP_TOOL_DEFINITIONS,
  mcpToolsForRole,
  PAGE_CAPABILITIES,
  pages,
  SETTINGS_CAPABILITIES,
  settingsSections,
  TOOL_CAPABILITIES,
} from "../src/contracts/index.js";

const ids = new Set(APPLICATION_CAPABILITIES.map((capability) => capability.id));

describe("browser capability catalog", () => {
  it("classifies Usage Monitoring as database-independent and human-only with local privacy boundaries", () => {
    const usage = APPLICATION_CAPABILITIES.find((cap) => cap.id === "usage");
    expect(usage).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      access: expect.stringContaining("Settings → Usage"),
    });
    expect(PAGE_CAPABILITIES.usage).toBe("usage");
    expect(pages.find((page) => page.id === "usage")?.database).toBe(false);
    expect(usage?.limitations).toContain("never prompts, replies, file paths or credentials");
    expect(usage?.limitations).toContain("never exposed to agents, MCP or awareness");
  });
  it("classifies Alerts as database-independent and human-only with strict internal links", () => {
    const alerts = APPLICATION_CAPABILITIES.find((cap) => cap.id === "alerts");
    expect(alerts).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      access: expect.stringContaining("Header → Alerts bell"),
    });
    expect(alerts?.limitations).toContain("Database-independent");
    expect(alerts?.limitations).toContain("never exposed to agents, MCP or awareness");
  });
  it("classifies Health Check as database-independent and human-only with redacted exports", () => {
    const health = APPLICATION_CAPABILITIES.find((cap) => cap.id === "health-check");
    expect(health).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      access: expect.stringContaining("Settings → Health Check"),
    });
    expect(PAGE_CAPABILITIES["health-check"]).toBe("health-check");
    expect(pages.find((page) => page.id === "health-check")?.database).toBe(false);
    expect(health?.limitations).toContain("never repair services or mutate state");
    expect(health?.limitations).toContain("omits hostname, IP addresses");
    expect(health?.limitations).toContain("Relay and awareness cannot run health probes");
  });
  it("classifies Heartbeat as database-independent with redacted read-only agent awareness", () => {
    const hb = APPLICATION_CAPABILITIES.find((cap) => cap.id === "heartbeat");
    expect(hb).toMatchObject({
      prerequisite: "none",
      agentAccess: "read",
      access: expect.stringContaining("Settings → Maintenance"),
    });
    expect(PAGE_CAPABILITIES.heartbeat).toBe("heartbeat");
    expect(TOOL_CAPABILITIES.code60_get_heartbeat_status).toBe("heartbeat");
    expect(pages.find((page) => page.id === "heartbeat")?.database).toBe(false);
    expect(hb?.limitations).toContain("code60_get_heartbeat_status");
    expect(hb?.limitations).toContain("Never replays uncertain work");
  });
  it("classifies Worker slots as read-only agent awareness of per-owner limits (#923)", () => {
    const slots = APPLICATION_CAPABILITIES.find((cap) => cap.id === "worker-slots");
    expect(slots).toMatchObject({ prerequisite: "none", agentAccess: "read" });
    expect(TOOL_CAPABILITIES.code60_get_worker_slots).toBe("worker-slots");
    expect(slots?.limitations).toContain("Per owner, no machine-wide pool");
    expect(slots?.limitations).toContain("refused, not queued");
    const workers = APPLICATION_CAPABILITIES.find((cap) => cap.id === "workers");
    expect(workers?.limitations).toContain("Idle workers keep their owner's slot");
  });
  it("describes bounded human-only JSON editing and recovery choices without runtime authority", () => {
    const mcp = APPLICATION_CAPABILITIES.find((cap) => cap.id === "mcp-servers");
    expect(mcp).toMatchObject({ prerequisite: "none", agentAccess: "human-only" });
    expect(PAGE_CAPABILITIES["mcp-servers"]).toBe("mcp-servers");
    expect(pages.find((page) => page.id === "mcp-servers")?.database).toBe(false);
    expect(mcp?.purpose).toContain("User and Project configuration tabs");
    expect(mcp?.purpose).toContain("Edit JSON");
    expect(mcp?.limitations).toContain(
      "requires a known project (loaded or not) and captured database identity",
    );
    expect(mcp?.limitations).toContain("valid unpinned backup");
    expect(mcp?.limitations).toContain("Pending recovery blocks affected writes");
    expect(mcp?.limitations).toContain("User and this project");
    expect(mcp?.confirmation).toContain("Save or Reset");
    expect(mcp?.purpose).toContain("Actions menu");
    expect(mcp?.purpose).toContain("project approval");
    expect(mcp?.limitations).toContain("idle Reconnect");
    expect(mcp?.limitations).toContain("Tests initialize/discover only");
    expect(mcp?.confirmation).toContain("stdio tests");
    expect(mcp?.purpose).toContain("safe troubleshooting report");
    expect(mcp?.limitations).toContain("newer edits or corrupt evidence block recovery");
    expect(mcp?.limitations).toContain("no force or lock deletion");
    expect(mcp?.confirmation).toContain("Complete/Roll back");
  });
  it("exposes the browser accent preference under Appearance without prerequisites", () => {
    expect(SETTINGS_CAPABILITIES.appearance).toBe("settings");
    expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "settings")).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      limitations: expect.stringContaining("Accent color picker"),
    });
  });
  it("describes updates as operator-run image replacement without granting update authority", () => {
    const updates = APPLICATION_CAPABILITIES.find((cap) => cap.id === "updates");
    expect(updates).toMatchObject({ prerequisite: "none", agentAccess: "human-only" });
    expect(updates?.limitations).toContain("no automatic checks or downloads");
    expect(updates?.limitations).toContain("recreating the container");
  });
  it("describes human-only header and sidebar navigation without a navigation column", () => {
    const navigation = APPLICATION_CAPABILITIES.find((cap) => cap.id === "page-navigation");
    expect(navigation).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      access: expect.stringContaining(
        "Activity bar → Relay (Ask, Mod+K), Chats, Campaigns, Projects, Search, Workspace and Settings icons",
      ),
      limitations: expect.stringMatching(
        /There is no navigation column\..*Primary Sidebar shows the one view.*Chats.*Campaigns.*Projects, Search or Settings\. It is beside every page.*only Hide sidebar beside Back and Forward.*closes it\..*Skip to main content.*Chats as the fallback/,
      ),
    });
    expect(navigation?.limitations).toContain(
      "Ask (Mod+K, Relay), Chats, Campaigns, Projects, Search, Workspace and Settings are in the activity bar",
    );
    expect(navigation?.limitations).toContain("the old System link opens Settings");
    expect(navigation?.limitations).toContain("Below 42rem it lies over the page");
  });
  it("describes content-title commands while keeping navigation and availability human-only", () => {
    const navigation = APPLICATION_CAPABILITIES.find((cap) => cap.id === "page-navigation");
    expect(navigation?.limitations).toContain(
      "Conversations keep their own actions in Chat History",
    );
    expect(navigation?.limitations).toContain(
      "Restoring a view never sends a request or grants approval",
    );
    expect(navigation?.prerequisite).toBe("none");
    expect(navigation?.agentAccess).toBe("human-only");
    expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "updates")?.access).toContain(
      "Updates",
    );
  });
  it("classifies bounded human-only navigation history without database prerequisites", () => {
    expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "navigation-history")).toMatchObject({
      access: "Workspace header → Back / Forward",
      prerequisite: "none",
      agentAccess: "human-only",
      limitations: expect.stringContaining("100 destinations"),
    });
    expect(
      APPLICATION_CAPABILITIES.find((cap) => cap.id === "navigation-history")?.limitations,
    ).toContain("Restoring a chat preserves drafts");
  });
  it("exposes conversational browser modes only through the orchestrator gateway", () => {
    expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "browser")).toMatchObject({
      prerequisite: "provider",
      purpose: expect.stringContaining("Headless, Visible or Existing Browser"),
      limitations: expect.stringContaining("unavailable to workers"),
    });
    for (const role of ["relay", "project"] as const)
      expect(mcpToolsForRole(role).find((tool) => tool.name === "code60_browser")).toMatchObject({
        kind: "browser",
        readOnly: false,
      });
  });
  it("describes all registered project Search with captured provenance and closed-source consent", () => {
    const search = APPLICATION_CAPABILITIES.find((capability) => capability.id === "search");
    expect(search).toMatchObject({ prerequisite: "database", agentAccess: "human-only" });
    expect(search?.purpose).toContain("open or closed");
    expect(search?.limitations).toContain("no selected project");
    expect(search?.limitations).toContain("pages of 50");
    expect(search?.confirmation).toContain("Open project or Cancel");
  });
  it("describes Carbon table search, bounded paging and named column controls without changing access", () => {
    const data = APPLICATION_CAPABILITIES.find((capability) => capability.id === "data");
    expect(data).toMatchObject({ prerequisite: "database", agentAccess: "read" });
    for (const detail of [
      "single-row selection",
      "backend paging scopes",
      "Earlier/Later",
      "toolbar buttons",
      "not agent-readable",
    ])
      expect(data?.limitations).toContain(detail);
  });
  it("describes Low density and line-free table defaults without replacing saved choices", () => {
    expect(
      APPLICATION_CAPABILITIES.find((capability) => capability.id === "settings"),
    ).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      purpose: expect.stringContaining(
        "Table defaults start at Low density (Carbon 64px rows), with row, column and heading lines off",
      ),
    });
  });
  it("describes interface text size in human-only settings", () => {
    const settings = APPLICATION_CAPABILITIES.find((capability) => capability.id === "settings");
    expect(settings?.purpose).toContain("interface text size");
    expect(settings?.agentAccess).toBe("human-only");
    expect(SETTINGS_CAPABILITIES.text).toBe("settings");
  });
  it("keeps the background jobs' stable identity, listed on Schedules with no editor", () => {
    expect(pages.find((page) => page.id === "automations")).toMatchObject({
      label: "Scheduled Jobs",
      database: false,
      internal: true,
    });
    const jobs = APPLICATION_CAPABILITIES.find((capability) => capability.id === "automations");
    expect(jobs).toMatchObject({
      label: "Background Jobs",
      access: expect.stringContaining("Settings → Schedules → Background Jobs"),
      prerequisite: "none",
      agentAccess: "human-only",
    });
    expect(jobs?.purpose).toContain("can no longer create or edit one");
    expect(jobs?.limitations).toContain("keep their schedule and run in the backend");
  });
  it("describes one schedule system for every conversation's timed work", () => {
    const schedules = APPLICATION_CAPABILITIES.find((capability) => capability.id === "schedules");
    expect(schedules?.access).toContain("code60_set_schedule");
    expect(schedules?.limitations).toContain("Only Relay and Custom Assistants set goals");
    for (const retired of ["agent-timers", "agent-goals"])
      expect(APPLICATION_CAPABILITIES.some((capability) => capability.id === retired)).toBe(false);
  });
  it("uses the Custom Assistants name with the existing stable capability ID", () => {
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "relay")?.purpose).not.toContain(
      "relay animation",
    );
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "relay")?.access).toContain(
      "Sidebar → Chats",
    );
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "custom-agents")).toMatchObject({
      label: "Custom Assistants",
      access: expect.stringContaining("Sidebar → Chats → Custom Assistants → New Assistant"),
      prerequisite: "none",
      agentAccess: "existing-tools",
    });
  });
  it("describes custom assistant management in the Chats history", () => {
    const access = APPLICATION_CAPABILITIES.find((c) => c.id === "custom-agents")?.access;
    expect(access).toContain(
      "assistant row or chat → Actions → Edit, Pause or Resume, Archive, Delete",
    );
    expect(access).toContain("Settings → Archive → row → Restore");
    expect(access).not.toContain("Archived Assistants");
  });
  it("describes human-only browser appearance without native window effects", () => {
    const settings = APPLICATION_CAPABILITIES.find((cap) => cap.id === "settings");
    expect(settings).toMatchObject({ prerequisite: "none", agentAccess: "human-only" });
    expect(settings?.purpose).not.toContain("whole-window background opacity");
    expect(settings?.purpose).toContain("Browser-native window management is outside Code60");
  });
  it("describes Apps-owned preferences and Updates with unchanged human-only access", () => {
    expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "updates")).toMatchObject({
      label: "Updates",
      access: "Settings → Updates",
      prerequisite: "none",
      agentAccess: "human-only",
    });
    expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "memory")?.access).toContain(
      "Settings → Memory",
    );
  });
  it("exposes theme and reading controls with local storage compatibility", () => {
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "settings")).toMatchObject({
      prerequisite: "none",
      agentAccess: "human-only",
      access: expect.stringContaining("Workspace → Color theme"),
      limitations: expect.stringContaining("Legacy decorative preferences remain stored"),
    });
  });
  it("describes chooser and Explorer navigation", () => {
    expect(
      APPLICATION_CAPABILITIES.find((c) => c.id === "projects")?.confirmation.includes(
        "standard Carbon tree view",
      ),
    ).toBe(true);
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "files")?.purpose).toContain(
      "In a project chat a double-click opens the file in its default app",
    );
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "open-with")).toMatchObject({
      agentAccess: "human-only",
      purpose: expect.stringContaining("Other…"),
      limitations: expect.stringContaining("Relay and Custom Assistant chats have no row menu"),
    });
  });
  it("locates a chat's views in the Chat Sidecar", () => {
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "files")).toMatchObject({
      access:
        "Chat → Chat Sidecar → New Tab or + menu → File Explorer, Terminal, Changes, Memory Recall or Subagents (toggle via upper-right header panel icon)",
      purpose: expect.stringContaining("Chat Sidecar"),
      limitations: expect.stringContaining("Alt+Left/Right reorders"),
      prerequisite: "runtime",
      agentAccess: "read",
    });
  });
  it("keeps navigation disclosures human-only and independent from execution", () => {
    const settings = APPLICATION_CAPABILITIES.find((capability) => capability.id === "settings");
    expect(settings).toMatchObject({ prerequisite: "none", agentAccess: "human-only" });
    expect(settings?.limitations).not.toContain("Navigation groups");
    expect(settings?.limitations).toContain(
      "Project and conversation disclosures retain their own state",
    );
    expect(settings?.limitations).not.toContain("Native desktop blur is macOS-only");
  });
  it("describes browser-only distribution and retained scheduler controls", () => {
    const browser = APPLICATION_CAPABILITIES.find((cap) => cap.id === "browser-runtime");
    expect(browser?.limitations).toContain("Node >=24.22.0 <25");
    expect(browser?.limitations).toContain("no installer, update or uninstall command");
    expect(browser?.limitations).toContain("Read-only code60 status");
    expect(browser?.limitations).toContain("never starts one");
    expect(browser?.limitations).toContain("Browsers connect without a code by default");
    expect(browser?.limitations).toContain("code60 pairing on/off/status");
    expect(browser?.limitations).toContain(
      "Closing or refreshing a browser preserves approved work",
    );
    const service = APPLICATION_CAPABILITIES.find((cap) => cap.id === "system-manager");
    expect(service?.limitations).toContain("no separate service to install");
    expect(service?.agentAccess).toBe("human-only");
  });
  it("describes the scheduler update ownership and executable prerequisites without agent authority", () => {
    const updates = APPLICATION_CAPABILITIES.find((cap) => cap.id === "updates");
    expect(updates?.limitations).toContain("does not update itself");
    expect(updates?.limitations).toContain("no update command");
    expect(updates?.agentAccess).toBe("human-only");
  });
  it("classifies Providers navigation and human management without retaining an Agents settings route", () => {
    expect(PAGE_CAPABILITIES.providers).toBe("providers");
    expect(PAGE_CAPABILITIES).not.toHaveProperty("provider");
    expect(SETTINGS_CAPABILITIES).not.toHaveProperty("agents");
    const providers = APPLICATION_CAPABILITIES.find((capability) => capability.id === "providers");
    expect(providers).toMatchObject({
      label: "Providers",
      access:
        "Settings → Providers → a row's drag handle, Move up or Move down, or Alt+Up Arrow and Alt+Down Arrow on a row; More actions beside a provider → Sign in again, Disconnect or Set as Primary; Settings → Providers → Code60 Agent → OpenRouter API key",
      prerequisite: "none",
    });
    expect(providers?.limitations).toContain("position 1 is the primary");
    expect(providers?.limitations).toContain(
      "Primary changes apply to new work without interrupting active turns",
    );
    expect(providers?.limitations).toContain(
      "explicit installation of pinned @openai/codex@0.171.0",
    );
    expect(providers?.limitations).toContain(
      "Custom launch commands and enterprise endpoints use manual setup",
    );
  });
  it("describes all catalog installation and browser login methods without new agent authority", () => {
    const capability = APPLICATION_CAPABILITIES.find((item) => item.id === "providers");
    expect(capability?.prerequisite).toBe("none");
    for (const label of [
      "Antigravity",
      "Claude subscription",
      "Anthropic Console",
      "Copilot",
      "Kiro",
      "Droid",
      "OpenCode",
      "code paste-back",
      "API-key entry",
    ])
      expect(capability?.limitations).toContain(label);
    expect(capability?.limitations).toContain("controlling setup dialog alone");
  });
  it("classifies model switching as provider-dependent and human-only with role-scoped defaults", () => {
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "model-settings")).toMatchObject({
      prerequisite: "provider",
      agentAccess: "human-only",
      limitations: expect.stringContaining("Workers do not follow parent changes"),
      confirmation: expect.stringContaining("Main derives saved values"),
    });
    expect(APPLICATION_CAPABILITIES.find((c) => c.id === "providers")?.purpose).toContain(
      "clear saved",
    );
  });
  it("maps the retired pages to the capabilities of the pages that took them over", () => {
    for (const id of ["assistants", "contributor-tools"])
      expect(APPLICATION_CAPABILITIES.find((c) => c.id === id)).toBeUndefined();
    expect(PAGE_CAPABILITIES.assistants).toBe("custom-agents");
    for (const id of ["apps", "advanced", "experiments", "contributor-tools"] as const)
      expect(PAGE_CAPABILITIES[id]).toBe("settings");
  });
  it("has unique, fully classified descriptors", () => {
    expect(ids.size).toBe(APPLICATION_CAPABILITIES.length);
    for (const capability of APPLICATION_CAPABILITIES) {
      expect(capability.id).toMatch(/^[a-z][a-z-]*$/);
      for (const field of ["label", "purpose", "access", "confirmation", "limitations"] as const)
        expect(capability[field].trim(), `${capability.id}.${field}`).not.toBe("");
    }
  });

  it("keeps the Projects page human-only behind a connected database", () => {
    expect(PAGE_CAPABILITIES.projects).toBe("project-pages");
    expect(APPLICATION_CAPABILITIES.find((entry) => entry.id === "project-pages")).toMatchObject({
      prerequisite: "database",
      agentAccess: "human-only",
    });
  });

  it("classifies every page, settings section and agent-visible tool without dangling references", () => {
    expect(Object.keys(PAGE_CAPABILITIES).sort()).toEqual(pages.map((page) => page.id).sort());
    expect(Object.keys(SETTINGS_CAPABILITIES).sort()).toEqual(
      settingsSections.map((section) => section.id).sort(),
    );
    expect(Object.keys(TOOL_CAPABILITIES).sort()).toEqual(
      MCP_TOOL_DEFINITIONS.map((tool) => tool.name).sort(),
    );
    for (const id of [
      ...Object.values(PAGE_CAPABILITIES),
      ...Object.values(SETTINGS_CAPABILITIES),
      ...Object.values(TOOL_CAPABILITIES),
    ])
      expect(ids, id).toContain(id);
  });

  it("keeps knowledge tools read-only and exposed to both orchestrator roles", () => {
    for (const role of ["relay", "project"] as const) {
      const names = mcpToolsForRole(role).map((tool) => tool.name);
      for (const tool of MCP_KNOWLEDGE_TOOL_DEFINITIONS) expect(names).toContain(tool.name);
      for (const name of names) expect(TOOL_CAPABILITIES[name], name).toBeDefined();
    }
    for (const tool of MCP_TOOL_DEFINITIONS)
      expect(isKnowledgeTool(tool.name)).toBe(tool.kind === "knowledge");
    for (const tool of MCP_KNOWLEDGE_TOOL_DEFINITIONS) {
      expect(tool.readOnly).toBe(true);
      expect(tool.destructive).toBe(false);
    }
    expect(mcpToolsForRole("relay").map((tool) => tool.name)).not.toContain(
      "code60_create_command",
    );
  });

  it("describes the current creation cards, folder confirmation and dollar commands", () => {
    const projects = APPLICATION_CAPABILITIES.find((capability) => capability.id === "projects");
    expect(projects).toMatchObject({
      prerequisite: "database",
      access: expect.stringContaining(
        "Chat History → New chat (Select Project, New Session, Stop project work, Forget)",
      ),
      confirmation: expect.stringContaining("Select a folder and choose it"),
      limitations: expect.stringContaining(
        "Archiving the last displayed project chat returns to Relay without creating a replacement",
      ),
    });
    expect(projects?.limitations).toContain(
      "Stop project work stops project work and Relay workers",
    );
    expect(projects?.limitations).toContain("keeps the project open");
    expect(projects?.confirmation).toContain("Stop project work confirmation");
    expect(projects?.limitations).toContain(
      "listed in Carbon's Chat History panel, the left sidebar",
    );
    expect(projects?.limitations).toContain("Project chat auto-names are limited to 19 characters");
    const commands = APPLICATION_CAPABILITIES.find((capability) => capability.id === "commands");
    expect(commands).toMatchObject({
      label: "Commands",
      prerequisite: "database",
      purpose: expect.stringContaining("$name"),
      access: expect.stringContaining("composer $ command picker"),
      limitations: expect.stringContaining("/name is plain text"),
    });
    for (const command of BUILTIN_COMMANDS)
      expect(commands?.purpose).toContain(`$${command.name}: ${command.description}`);
    expect(commands?.limitations).toContain("only in project orchestrator chats");
    expect(commands?.limitations).toContain("not Relay or worker chats");
    expect(commands?.limitations).toContain("do not grant new execution authority");
  });

  it("classifies Vector codebase search with read-only agent access and ONNX/main-branch limits", () => {
    const cap = APPLICATION_CAPABILITIES.find((item) => item.id === "codebase-search");
    expect(cap).toMatchObject({
      prerequisite: "git",
      agentAccess: "read",
      status: "shipped",
    });
    expect(cap?.purpose).toContain("ONNX");
    expect(cap?.limitations).toContain("non-mutating origin fetch");
    expect(TOOL_CAPABILITIES.code60_search_codebase).toBe("codebase-search");
    expect(TOOL_CAPABILITIES.code60_codebase_index_status).toBe("codebase-search");
  });

  it("partitions every capability into bounded semantic reference files", async () => {
    const mapped = CAPABILITY_CATEGORIES.flatMap((category) => category.capabilities);
    expect(new Set(mapped).size).toBe(mapped.length);
    expect([...mapped].sort()).toEqual([...ids].sort());

    const docs = capabilityDocuments();
    expect(capabilityReference()).toContain("mjholliday/code60");
    for (const doc of docs) {
      expect(doc.content.split("\n").length, `${doc.path} lines`).toBeLessThanOrEqual(150);
      expect(Buffer.byteLength(doc.content, "utf8"), `${doc.path} bytes`).toBeLessThanOrEqual(
        10_240,
      );
      await expect(doc.content).toMatchFileSnapshot(`../${doc.path}`);
    }

    const expectedFiles = new Set([
      "INDEX.md",
      ...docs.map((doc) => doc.path.split("/").at(-1) ?? ""),
    ]);
    const actualFiles = (
      await readdir(new URL("../knowledge/reference/capabilities", import.meta.url))
    ).filter((name) => name.endsWith(".md"));
    expect(actualFiles.filter((name) => !expectedFiles.has(name))).toEqual([]);
  });

  it("describes session-owned views and file tabs without changing their runtime prerequisite", () => {
    expect(APPLICATION_CAPABILITIES.find((capability) => capability.id === "files")).toMatchObject({
      prerequisite: "runtime",
      purpose: expect.stringContaining("active chat or worker session"),
      limitations: expect.stringContaining(
        "Sidecar tabs, order and selection are independent per session",
      ),
    });
  });

  it("describes bounded active file subscriptions and reachable archived review evidence", () => {
    const files = APPLICATION_CAPABILITIES.find((capability) => capability.id === "files");
    expect(files?.limitations).toContain("Tabs that are not on show release file subscriptions");
    expect(files?.limitations).toContain("exact active file subscription");
    expect(files?.limitations).toContain("Archived reviews remain read-only");
  });

  it("describes sidebar activity as runtime-dependent presentation", () => {
    expect(
      APPLICATION_CAPABILITIES.find((capability) => capability.id === "activity"),
    ).toMatchObject({
      prerequisite: "runtime",
      access: expect.stringContaining("chat history sidebar names"),
      purpose: expect.stringContaining("custom assistants and Relay"),
      limitations: expect.stringContaining("reduced motion and forced colors"),
    });
  });
});
it("describes LAN beta as human-only and separate from local pairing policy", () => {
  expect(PAGE_CAPABILITIES["web-server"]).toBe("web-server");
  expect(APPLICATION_CAPABILITIES.find((cap) => cap.id === "web-server")).toMatchObject({
    agentAccess: "human-only",
    prerequisite: "none",
    access: "Settings → Remote Access (Beta)",
    limitations: expect.stringContaining("LAN always requires pairing"),
    confirmation: expect.stringContaining("123-456"),
  });
});

describe("the tools of a campaign's agents", () => {
  const dispatchFor = (role: Parameters<typeof mcpToolsForRole>[0]) => {
    const tool = mcpToolsForRole(role).find(({ name }) => name === "code60_dispatch_agent");
    const schema = tool?.inputSchema as { properties: object; required?: readonly string[] };
    return { description: tool?.description ?? "", schema };
  };

  it("tell a Work Owner and an assistant of the task, and that nothing is merged", () => {
    for (const role of ["work-owner", "campaign-assistant"] as const) {
      const { description, schema } = dispatchFor(role);
      expect(description).toContain("never merges that branch into the project folder");
      expect(description).toContain("as campaignTask");
      expect(schema.properties).toHaveProperty("campaignTask");
      expect(schema.properties).not.toHaveProperty("exploratory");
    }
    // Only an assistant is held to it.
    expect(dispatchFor("work-owner").schema.required).not.toContain("campaignTask");
    expect(dispatchFor("campaign-assistant").schema.required).toContain("campaignTask");
    expect(dispatchFor("assistant").schema.properties).not.toHaveProperty("campaignTask");
  });

  it("say that a campaign's subagents have one of its tools, where the others are refused", () => {
    const campaigns = APPLICATION_CAPABILITIES.find((item) => item.id === "campaigns");
    expect(TOOL_CAPABILITIES.code60_open_campaign_home).toBe("campaigns");
    // The capability lists the tool, so its limits must not say workers are refused all of them.
    expect(campaigns?.limitations).toContain(
      "Relay, other Custom Assistants, workers and other chats are refused; subagents get only code60_open_campaign_home.",
    );
  });

  it("give an assistant the campaign's tools, but not the Work Owner's questions to the person", () => {
    const names = (role: Parameters<typeof mcpToolsForRole>[0]) =>
      mcpToolsForRole(role).map(({ name }) => name as string);
    const assistant = names("campaign-assistant");
    for (const name of ["code60_tasks", "code60_workspace", "code60_deliver", "code60_review"])
      expect(assistant).toContain(name);
    for (const name of ["code60_ask_person", "code60_list_campaigns"])
      expect(assistant).not.toContain(name);
    expect(names("assistant")).not.toContain("code60_tasks");
  });

  it("offer each role exactly its tools, and the campaign's only inside a campaign (#1121)", () => {
    const names = (role: Parameters<typeof mcpToolsForRole>[0]) =>
      mcpToolsForRole(role).map(({ name }) => name as string);
    const all = MCP_TOOL_DEFINITIONS.map(({ name }) => name as string);
    const without = (list: string[], ...drop: string[]) =>
      list.filter((name) => !drop.includes(name));
    const campaign: string[] = [...CAMPAIGN_TOOLS];
    expect(campaign).toEqual([
      "code60_tasks",
      "code60_workspace",
      "code60_ask_person",
      "code60_deliver",
      "code60_review",
    ]);
    const projectChatControl = [
      "code60_create_command",
      "code60_setup_git",
      "code60_resume_agent",
      "code60_read_review",
      "code60_address_feedback",
    ];
    // Only Relay and Work Owners manage assistants.
    const assistantTools: string[] = [...ASSISTANT_TOOLS];
    // Only a campaign's Work Owner and assistants read and propose its rules (A-006).
    const ruleTools: string[] = [...CAMPAIGN_RULE_TOOLS];
    // Only a campaign's Work Owner and assistants open its Home tab; its subagents get the same
    // tool from a server of their own, and no chat outside a campaign is offered it.
    const home = "code60_open_campaign_home";
    expect(all).toContain(home);
    const relayTools = without(all, ...campaign, ...projectChatControl, ...ruleTools, home);
    const assistant = without(relayTools, "code60_list_campaigns", ...assistantTools);
    expect(names("work-owner")).toEqual(without(all, "code60_list_campaigns"));
    expect(names("project")).toEqual(
      without(all, "code60_list_campaigns", ...campaign, ...assistantTools, ...ruleTools, home),
    );
    expect(names("assistant")).toEqual(assistant);
    expect(names("relay")).toEqual(relayTools);
    expect(names("campaign-assistant")).toEqual(
      all.filter(
        (name) =>
          assistant.includes(name) ||
          ruleTools.includes(name) ||
          name === home ||
          (campaign.includes(name) && name !== "code60_ask_person"),
      ),
    );
  });
});
