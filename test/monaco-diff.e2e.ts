import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { fixturePage } from "./fixtures/static-page.js";

// Supporting renderer integration: the real diff editor and app stylesheet, synthetic content.
test("browser: review diff gutter draws +/- signs with the codicon font, not the editor font", async ({
  browser,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "code60-monaco-diff-"));
  let app: Awaited<ReturnType<typeof fixturePage>> | undefined;
  try {
    await build({
      configFile: false,
      define: { "process.env.NODE_ENV": JSON.stringify("development") },
      logLevel: "error",
      build: {
        outDir: directory,
        assetsInlineLimit: 0,
        lib: {
          entry: resolve("test/fixtures/monaco-diff.tsx"),
          formats: ["es"],
          fileName: () => "fixture.js",
          cssFileName: "fixture",
        },
      },
    });
    await writeFile(
      join(directory, "index.html"),
      '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="./fixture.css"><div id="root"></div><script type="module" src="./fixture.js"></script>',
    );
    app = await fixturePage(browser, directory);
    const page = app.page;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const editor = page.locator(".review-panel .review-diff-editor");
    for (const sign of ["insert-sign", "delete-sign"]) {
      const icon = editor.locator(`.${sign}.codicon`).first();
      await expect(icon).toBeVisible();
      await expect(icon).toHaveCSS("font-family", "codicon");
    }
    // The fix must not leak into the editor text, which keeps the app monospace stack.
    await expect(editor.locator(".view-lines").first()).not.toHaveCSS("font-family", "codicon");
    // The face must actually load; a missing or blocked font file would still render boxes.
    const faces = await page.evaluate(
      async () => (await document.fonts.load("16px codicon")).length,
    );
    expect(faces).toBe(1);
    await page.screenshot({ path: test.info().outputPath("monaco-diff-gutter.png") });
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
