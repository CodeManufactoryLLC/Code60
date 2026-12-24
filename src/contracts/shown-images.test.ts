import { describe, expect, it } from "vitest";
import {
  renderShowImageToolText,
  SHOW_IMAGE_TOOL,
  SHOWN_IMAGE_LIMITS,
  shownImageCaption,
  shownImageType,
} from "./shown-images.js";

const bytes = (...values: number[]) => Uint8Array.from(values);

describe("shown image signatures", () => {
  it("knows PNG, JPEG, GIF and WebP by their first bytes", () => {
    expect(shownImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe(
      "image/png",
    );
    expect(shownImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(shownImageType(new TextEncoder().encode("GIF89a...."))).toBe("image/gif");
    expect(shownImageType(new TextEncoder().encode("GIF87a...."))).toBe("image/gif");
    expect(shownImageType(new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))).toBe(
      "image/webp",
    );
  });

  it("refuses anything else, whatever it is called", () => {
    expect(
      shownImageType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    ).toBeUndefined();
    expect(shownImageType(new TextEncoder().encode("GIF90a"))).toBeUndefined();
    expect(
      shownImageType(new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WAVE")),
    ).toBeUndefined();
    expect(shownImageType(bytes())).toBeUndefined();
  });
});

describe("shown image captions", () => {
  it("keeps one trimmed line of plain text", () => {
    expect(shownImageCaption("  Login page\nafter the fix\u0007 ")).toBe(
      "Login page after the fix",
    );
    expect(shownImageCaption("<b>bold</b>")).toBe("<b>bold</b>");
  });

  it("drops an empty or non-text caption and shortens a long one", () => {
    expect(shownImageCaption("   ")).toBeUndefined();
    expect(shownImageCaption(42)).toBeUndefined();
    expect([...(shownImageCaption("é".repeat(500)) ?? "")]).toHaveLength(
      SHOWN_IMAGE_LIMITS.caption,
    );
  });
});

it("describes the tool with the limits Code60 enforces", () => {
  expect(renderShowImageToolText()).toBe(`code60_show_image: ${SHOW_IMAGE_TOOL.description}`);
  expect(SHOW_IMAGE_TOOL.description).toContain("5 MiB");
  expect(SHOW_IMAGE_TOOL.description).toContain(`at most ${SHOWN_IMAGE_LIMITS.perTurn} images`);
  expect(SHOW_IMAGE_TOOL.inputSchema.required).toEqual(["path"]);
});
