import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

/** Sizes Windows asks for: tray and title bar (16 to 32), taskbar and lists (48, 64), large views (256). */
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

/** The application icon drawn at one size, as PNG bytes. */
async function render(browser, size) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  });
  try {
    const bytes = await readFile(new URL("../packaging/icon.png", import.meta.url));
    const source = `data:image/png;base64,${bytes.toString("base64")}`;
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="${source}">`,
    );
    await page.waitForFunction(() => document.images[0]?.complete);
    return { size, png: await page.screenshot({ omitBackground: true }) };
  } finally {
    await page.close();
  }
}

/** An .ico file holding each PNG as its own entry (PNG entries are valid since Windows Vista). */
export function icoFile(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

const browser = await chromium.launch({ headless: true });
try {
  // The drawing is the source when it is present; otherwise the existing PNG is.
  const drawing = new URL("../packaging/icon.svg", import.meta.url);
  if (existsSync(drawing)) {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 1024 },
      deviceScaleFactor: 1,
    });
    await page.goto(drawing.href);
    await page.screenshot({
      path: fileURLToPath(new URL("../packaging/icon.png", import.meta.url)),
      omitBackground: true,
    });
  }
  await writeFile(
    fileURLToPath(new URL("../packaging/icon.ico", import.meta.url)),
    icoFile(await Promise.all(ICO_SIZES.map((size) => render(browser, size)))),
  );
} finally {
  await browser.close();
}
