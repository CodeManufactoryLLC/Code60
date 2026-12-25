import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page, test } from "@playwright/test";
import { loadedProjects, storedProjects } from "../src/bridge/index.js";
import { openMcpServers, openSettingsPage } from "./fixtures/browser-actions.js";
import { browserApp, createDatabase, onboard, openProject } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import {
  fakeGithub,
  issueFixture,
  json,
  pullFixture,
  signedInKeychain,
} from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const snapshot = (page: Page) => page.evaluate(() => window.code60.snapshot());
const loadedPaths = async (page: Page) =>
  loadedProjects(await snapshot(page)).map((project) => project.path);

test("browser: the GitHub page and project MCP configuration work for stored projects that are not loaded", async ({
  browser,
}, info) => {
  // The sign-in is synthetic and sits in an in-memory keychain; the keychain and the GitHub
  // network are the only replaced boundaries (TEST-1.1.1).
  const token = syntheticSecret("github", "app", "browser", "stored-projects");
  const github = fakeGithub(token, {
    "/user": () => json({ login: "octo", name: "Octo Cat" }),
    "/repos/acme/alpha/pulls": () => json([pullFixture(1, { title: "alpha pull 1" })]),
    "/repos/acme/alpha/issues": () => json([]),
    "/repos/acme/beta/pulls": () => json([pullFixture(4, { title: "beta pull 4" })]),
    "/repos/acme/beta/issues": () => json([issueFixture(6, { title: "beta issue 6" })]),
  });
  const fixture = await browserApp(
    browser,
    undefined,
    undefined,
    undefined,
    undefined,
    {},
    { githubFetch: github.network, credentials: signedInKeychain(token).port },
  );
  const shot = async (page: Page, name: string) => {
    const path = info.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await info.attach(name, { path, contentType: "image/png" });
  };
  for (const name of ["alpha", "beta"]) {
    const repo = join(fixture.directory, name);
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await writeFile(join(repo, "README.md"), `${name}\n`);
    execFileSync("git", ["add", "."], { cwd: repo });
    commitFixture(repo);
    execFileSync("git", ["remote", "add", "origin", `git@github.com:acme/${name}.git`], {
      cwd: repo,
    });
  }
  const beta = join(fixture.directory, "beta");
  try {
    let { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "alpha");
    await expect.poll(async () => storedProjects(await snapshot(page)).length).toBe(1);

    // beta is stored but was never opened, as after an idle unload: it is not loaded.
    await page.context().close();
    const database = new DatabaseSync(join(fixture.directory, "projects.sqlite"));
    database
      .prepare("INSERT INTO code60_projects (path, opened_at, id) VALUES (?, ?, ?)")
      .run(beta, new Date().toISOString(), randomUUID());
    database.close();
    await fixture.restart();
    page = (await fixture.open()).page;
    await expect(page.getByRole("banner", { name: "Code60" })).toBeVisible();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "light");
    await expect.poll(async () => storedProjects(await snapshot(page)).length).toBe(2);
    expect(await loadedPaths(page)).not.toContain(beta);

    // GitHub: both repositories can be chosen, and the one picked is read without loading it.
    await openSettingsPage(page, "GitHub");
    const main = page.getByRole("main", { name: "GitHub", exact: true });
    const switcher = main.getByRole("combobox", { name: "Repository", exact: true });
    await expect(switcher.getByRole("option")).toHaveText(["acme/alpha", "acme/beta"]);
    await switcher.selectOption("acme/beta");
    await expect(switcher).toHaveValue("acme/beta");
    const pulls = main.getByRole("table", { name: "Open pull requests", exact: true });
    await expect(pulls.getByRole("link", { name: "beta pull 4", exact: true })).toBeVisible();
    await expect(main.getByText(/open project/i)).toHaveCount(0);
    expect(await loadedPaths(page)).not.toContain(beta);
    await shot(page, "github-unloaded-project-light");

    // Project MCP configuration: both projects are offered, and one is edited without loading it.
    await openMcpServers(page);
    await page.getByRole("tab", { name: "Project", exact: true }).click();
    const project = page.getByRole("combobox", { name: "Project", exact: true });
    await expect(project.getByRole("option")).toHaveText(["alpha", "beta"]);
    await project.selectOption({ label: "beta" });
    const panel = page.locator("#panel-mcp-servers");
    await expect(panel.getByText("No servers.", { exact: true })).toBeVisible();
    await expect(panel.getByText(/open a project/i)).toHaveCount(0);
    await panel.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit JSON", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /^Edit JSON:/ });
    await expect(dialog.locator(".mcp-json-editor .monaco-editor")).toBeVisible();
    const text =
      '{"version":1, "servers":{"docs":{"label":"Beta docs","enabled":false,"type":"stdio","command":"never-launch"}}}\n';
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await page.locator(".mcp-json-editor .inputarea").focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+v");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByText("Beta docs", { exact: true })).toBeVisible();
    expect(await readFile(join(fixture.directory, "beta", ".code60", "mcp.json"), "utf8")).toBe(
      text,
    );
    expect(await loadedPaths(page)).not.toContain(beta);
    await shot(page, "mcp-unloaded-project-light");
  } finally {
    await fixture.close();
  }
});
