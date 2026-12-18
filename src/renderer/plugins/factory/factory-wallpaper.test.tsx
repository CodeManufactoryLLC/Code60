import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { wallpaperMaxBytes, wallpaperProblem } from "./factory-wallpaper.js";
import { FactoryWallpaperSetting } from "./factory-wallpaper-setting.js";

it("takes an image up to the size limit and refuses anything else", () => {
  expect(wallpaperProblem({ type: "image/png", size: 1024 })).toBeUndefined();
  expect(wallpaperProblem({ type: "image/jpeg", size: wallpaperMaxBytes })).toBeUndefined();
  expect(wallpaperProblem({ type: "image/webp", size: wallpaperMaxBytes + 1 })).toBe(
    "Choose an image of 20 MB or less.",
  );
  expect(wallpaperProblem({ type: "application/pdf", size: 1024 })).toBe("Choose an image file.");
  expect(wallpaperProblem({ type: "", size: 1024 })).toBe("Choose an image file.");
});

it("offers Choose Image, and no Remove, before a wallpaper is saved", () => {
  const html = renderToStaticMarkup(createElement(FactoryWallpaperSetting));
  expect(html).toContain("Factory wallpaper");
  expect(html).toContain("Choose Image");
  expect(html).toContain('accept="image/*"');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Remove<\/button>/);
  expect(html).not.toContain("<img");
});
