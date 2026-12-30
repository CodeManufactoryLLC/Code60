import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openChat, openMcpServers, openSettingsPage } from "./fixtures/browser-actions.js";
import { browserApp, createDatabase, onboard } from "./fixtures/browser-app.js";

async function serverPage(page: Page) {
  await openSettingsPage(page, "Remote Access (Beta)");
  await expect(
    page.getByRole("heading", { name: "Remote Access (Beta)", exact: true }),
  ).toBeVisible();
  return page.getByRole("main", { name: "Remote Access (Beta)", exact: true });
}

test("browser: Remote Access (Beta) is available before provider setup", async ({ browser }) => {
  const fixture = await browserApp(browser, [], false);
  try {
    const local = await fixture.open();
    const setup = local.page.locator(".agent-setup-dialog");
    await setup
      .locator(".cds--modal-footer")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await local.page.getByRole("button", { name: "Remote Access (Beta)", exact: true }).click();
    const settings = local.page.getByRole("main", { name: "Remote Access (Beta)", exact: true });
    await expect(settings.getByRole("switch")).toBeEnabled();
    await expect(settings.locator("p[role=status]")).toHaveText("Off");
    await local.page.setViewportSize({ width: 960, height: 400 });
    const first = settings.getByRole("heading", { level: 2 }).first();
    const last = settings.getByRole("button", { name: "Connect", exact: true });
    await expect(first).toBeInViewport();
    await expect(last).toBeAttached();
    await expect(last).not.toBeInViewport();
    // Wheel input catches clipped panels that Playwright can still scroll programmatically.
    await first.hover();
    const distance = await settings.evaluate((element) => element.scrollHeight);
    await local.page.mouse.wheel(0, distance);
    await expect(last).toBeInViewport({ ratio: 1 });
    await local.page.mouse.wheel(0, -distance);
    await expect(first).toBeInViewport({ ratio: 1 });
    const aws = settings.getByRole("region", { name: "Run Code60 on AWS" });
    const size = aws.getByLabel("Server size");
    await expect(size).toHaveValue("m6i.xlarge");
    await expect(aws.getByLabel("Monthly estimate")).toHaveText("$234.15 USD");
    await local.page.setViewportSize({ width: 1440, height: 880 });
    await aws.scrollIntoViewIfNeeded();
    await local.page.screenshot({ path: test.info().outputPath("aws-launch.png") });
    await size.selectOption("m6i.2xlarge");
    await expect(aws.getByLabel("Monthly estimate")).toHaveText("$374.31 USD");
    await size.selectOption("m7i-flex.large");
    await expect(aws.getByLabel("Monthly estimate")).toHaveText("$163.89 USD");
    // Stop at the AWS boundary. Never send a test request to the real console.
    await local.page
      .context()
      .route("https://us-east-1.console.aws.amazon.com/**", (route) =>
        route.fulfill({ contentType: "text/html", body: "Review stack" }),
      );
    const review = local.page.context().waitForEvent("page");
    await aws.getByRole("button", { name: "Deploy on AWS" }).click();
    const popup = await review;
    await expect(popup).toHaveURL(/#\/stacks\/create\/review\?.*param_InstanceType=m7i-flex.large/);
    const params = new URLSearchParams(new URL(popup.url()).hash.split("?")[1]);
    expect(params.get("templateURL")).toMatch(/\/[0-9a-f]{64}\/server-v2\.json$/);
    expect(params.has("param_ClientCidr")).toBe(false);
    expect(await popup.evaluate(() => window.opener === null)).toBe(true);
    await popup.close();
    await expect(aws.getByText(/blank to sign in from anywhere/)).toBeVisible();
    await expect(aws.getByText("AWS browser terminal")).toBeVisible();
    await expect(aws.getByText("sudo /usr/local/sbin/code60-server pair")).toBeVisible();
    await local.page.setViewportSize({ width: 390, height: 740 });
    expect(await aws.evaluate((section) => section.scrollWidth <= section.clientWidth)).toBe(true);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    const snapshot = await local.page.evaluate(() => window.code60.snapshot());
    expect(snapshot.agentSetup?.complete).toBe(false);
    expect(snapshot.database).toBe(
      join(fixture.env.XDG_DATA_HOME, "code60/databases/default.sqlite"),
    );
    expect(await readdir(fixture.processLog)).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test("browser: LAN beta pairs an HTTP browser, preserves approved work on disable and restores local access", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  const remote = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const gate = join(fixture.directory, "finish-lan-work");
  const errors: string[] = [];
  try {
    const local = await fixture.open();
    local.page.on("pageerror", (error) => errors.push(error.message));
    await onboard(local.page);
    await createDatabase(local.page, fixture.directory);
    await expect(local.page.getByRole("banner", { name: "Code60" })).toBeVisible();
    const settings = await serverPage(local.page);
    const toggle = settings.getByRole("switch", { name: "Allow local access", exact: true });
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    await toggle.press("Space");
    await expect(settings.locator("p[role=status]")).toHaveText("Listening");
    const url = await settings.getByRole("link").getAttribute("href");
    expect(url).toMatch(/^http:\/\/(?:10\.|172\.|192\.168\.)/);
    if (!url) throw new Error("Missing LAN URL");
    const code = settings.getByLabel("LAN pairing code", { exact: true });
    await expect(code).toHaveText(/^[0-9]{3}-[0-9]{3}$/);
    const previous = await code.textContent();
    await local.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await settings.getByRole("button", { name: "Copy code", exact: true }).click();
    await expect
      .poll(() => local.page.evaluate(() => navigator.clipboard.readText()))
      .toBe(previous);
    await settings.getByRole("button", { name: "New code", exact: true }).click();
    await expect(code).not.toHaveText(previous ?? "");
    const activeCode = await code.textContent();
    const state = await readFile(
      join(fixture.directory, "state/code60/gateway/settings.json"),
      "utf8",
    );
    expect(state).toContain('"webServerEnabled":true');
    expect(state).not.toContain(activeCode);
    expect(JSON.stringify(await local.page.evaluate(() => window.code60.snapshot()))).not.toContain(
      activeCode,
    );
    await local.page.screenshot({ path: test.info().outputPath("web-server-local.png") });
    const page = await remote.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");
    await expect(page.getByLabel("Pairing code", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Pairing code", { exact: true })).toBeFocused();
    await expect(page.getByLabel("Pairing code", { exact: true })).toHaveAttribute(
      "inputmode",
      "numeric",
    );
    await page.getByLabel("Pairing code", { exact: true }).fill(previous ?? "");
    await page.getByRole("button", { name: "Connect to Code60", exact: true }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Pairing code not recognized" }),
    ).toContainText("Pairing code not recognized");
    await page
      .getByLabel("Pairing code", { exact: true })
      .fill(` ${activeCode?.replace("-", " ") ?? ""} `);
    await page.getByRole("button", { name: "Connect to Code60", exact: true }).click();
    await page.getByRole("button", { name: "Take control", exact: true }).click();
    await expect(page.getByRole("banner", { name: "Code60" })).toBeVisible();
    const beforeMcp = await readdir(fixture.processLog);
    await openMcpServers(page);
    await page.getByRole("button", { name: "Add server", exact: true }).click();
    const form = page.getByRole("dialog", { name: /Add MCP server/ });
    await form.getByLabel("Server ID", { exact: true }).fill("lan-docs");
    await form.getByLabel("Label", { exact: true }).fill("LAN documentation");
    await form.getByLabel("Command", { exact: true }).fill("must-never-launch");
    await form.getByRole("button", { name: "Add argument", exact: true }).click();
    await form.getByLabel("Argument 1", { exact: true }).fill("public-argument");
    await form.getByRole("button", { name: "Save server", exact: true }).click();
    await expect(form).toHaveCount(0);
    const mcpPath = join(fixture.directory, "config/code60/mcp.json");
    expect(JSON.parse(await readFile(mcpPath, "utf8")).servers["lan-docs"]).toMatchObject({
      enabled: false,
      command: "must-never-launch",
      args: ["public-argument"],
    });
    expect((await stat(mcpPath)).mode & 0o777).toBe(0o600);
    await page
      .locator("#panel-mcp-servers")
      .getByRole("button", { name: "Actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit JSON", exact: true }).click();
    const jsonDialog = page.getByRole("dialog", { name: /^Edit JSON:/ });
    await expect(jsonDialog.locator(".monaco-editor")).toBeVisible();
    await jsonDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(jsonDialog).toHaveCount(0);
    await page
      .locator("#panel-mcp-servers")
      .getByRole("button", { name: "Actions", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Review troubleshooting report", exact: true })
      .click();
    const report = page.getByRole("dialog", {
      name: "Safe MCP troubleshooting report",
      exact: true,
    });
    const safeReport = await report.locator("pre").textContent();
    expect(safeReport).not.toContain("LAN documentation");
    await expect(report.getByRole("button", { name: "Close report", exact: true })).toBeFocused();
    await report.getByRole("button", { name: "Copy safe report", exact: true }).click();
    await expect(page.getByText("Safe report copied.", { exact: true })).toBeAttached();
    await expect
      .poll(() => local.page.evaluate(() => navigator.clipboard.readText()))
      .toBe(safeReport);
    await report.getByRole("button", { name: "Close report", exact: true }).click();
    expect(await readdir(fixture.processLog)).toEqual(beforeMcp);
    const remoteSettings = await serverPage(page);
    await expect(remoteSettings.getByRole("switch")).toBeDisabled();
    await expect(remoteSettings.getByRole("button", { name: "Deploy on AWS" })).toHaveCount(0);
    await expect(remoteSettings.getByLabel("LAN pairing code")).toHaveCount(0);
    await expect(
      remoteSettings.getByText("Manage access on the computer running Code60."),
    ).toBeVisible();
    await openChat(page);
    const chat = page.locator(".orchestration-chat-page:visible");
    const composer = chat.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill(
      JSON.stringify([
        { message: "LAN request accepted" },
        { waitForFile: gate },
        { write: { path: "lan-result.txt", content: "completed after LAN disable\n" } },
        { message: "LAN work completed" },
      ]),
    );
    await composer.press("Enter");
    // The outgoing fixture command contains the reply text too.
    const reply = chat
      .locator('.chat-row[data-kind="reply"]')
      .filter({ hasText: "LAN request accepted" });
    await expect(reply).toBeVisible();
    const directory = (await page.evaluate(() => window.code60.snapshot())).chats.find(
      (entry) => entry.kind === "relay" && !entry.customAgentId,
    )?.directory;
    if (!directory) throw new Error("Missing owned conversation directory");
    const launches = await readdir(fixture.processLog);
    await reply.getByRole("button", { name: "Copy message", exact: true }).click();
    await expect
      .poll(() => local.page.evaluate(() => navigator.clipboard.readText()))
      .toBe("LAN request accepted");
    await local.page.getByRole("button", { name: "Take control", exact: true }).click();
    const localSettings = await serverPage(local.page);
    await expect(localSettings.getByRole("switch")).toBeEnabled();
    await localSettings.getByRole("switch").press("Space");
    await expect(localSettings.locator("p[role=status]")).toHaveText("Off");
    expect(await readdir(fixture.processLog)).toEqual(launches);
    await writeFile(gate, "continue\n");
    await expect
      .poll(() =>
        readFile(join(directory, "lan-result.txt"), "utf8").catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          },
        ),
      )
      .toBe("completed after LAN disable\n");
    await openChat(local.page);
    await expect(local.page.locator(".orchestration-chat-page:visible")).toContainText(
      "LAN work completed",
    );
    expect((await fetch(fixture.gateway.origin)).status).toBe(200);
    await expect(fetch(url, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
    expect(errors).toEqual([]);
  } finally {
    await writeFile(gate, "continue\n").catch(() => {});
    await remote.close();
    await fixture.close();
  }
});
