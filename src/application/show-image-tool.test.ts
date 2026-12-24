import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SHOWN_IMAGE_LIMITS, SHOWN_IMAGE_RESULT } from "../contracts/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import { callShowImage, readShowImageFile, showImageResources } from "./show-image-tool.js";

type Context = Parameters<SessionResourceFactory>[0];

async function folders() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "code60-show-image-")));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const work = join(base, "work");
  const outside = join(base, "outside");
  await mkdir(join(work, "shots"), { recursive: true });
  await mkdir(outside);
  const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: "navy" } })
    .png()
    .toBuffer();
  await writeFile(join(work, "shots", "login.png"), png);
  await writeFile(join(outside, "secret.png"), png);
  return { base, work, outside, png };
}

const context = (cwd: string, showImage?: Context["controls"]["showImage"]): Context => ({
  runId: "r1",
  provider: "fixture",
  cwd,
  controls: {
    idle: () => false,
    canRestore: () => false,
    reconnect: async () => {},
    ...(showImage ? { showImage } : {}),
  },
});

describe("readShowImageFile", () => {
  it("reads a file inside the working folder by a relative or an absolute path", async () => {
    const { work, png } = await folders();
    const relative = await readShowImageFile({ path: "shots/login.png", caption: " Login " }, work);
    expect(relative.bytes.equals(png)).toBe(true);
    expect(relative.caption).toBe("Login");
    const absolute = await readShowImageFile({ path: join(work, "shots", "login.png") }, work);
    expect(absolute.bytes.equals(png)).toBe(true);
    expect(absolute).not.toHaveProperty("caption");
  });

  it.each([
    [
      "an absolute path elsewhere",
      (outside: string) => join(outside, "secret.png"),
      /inside your working folder/,
    ],
    ["a '..' step", () => "../outside/secret.png", /cannot contain '\.\.'/],
    ["a '..' step that stays inside", () => "shots/../shots/login.png", /cannot contain '\.\.'/],
    ["a URL", () => "https://example.com/a.png", /not a URL/],
    ["a data URL", () => "data:image/png;base64,iVBORw0KGgo=", /not a URL/],
    ["a file URL", () => "file:///etc/hosts", /not a URL/],
    ["a missing file", () => "shots/none.png", /no file at that path/],
    ["a folder", () => "shots", /not a file/],
    ["the folder itself", () => ".", /inside your working folder/],
  ])("refuses %s", async (_name, path, reason) => {
    const { work, outside } = await folders();
    await expect(readShowImageFile({ path: path(outside) }, work)).rejects.toThrow(reason);
  });

  it("also reads a project chat's project folder, by absolute path only", async () => {
    const { work, outside, png } = await folders();
    const shot = join(outside, "secret.png");
    expect((await readShowImageFile({ path: shot }, work, outside)).bytes.equals(png)).toBe(true);
    // A relative path is read from the agent's own folder.
    await expect(readShowImageFile({ path: "secret.png" }, work, outside)).rejects.toThrow(
      /no file at that path/,
    );
  });

  it("refuses a symlink that resolves outside the folder", async () => {
    const { work, outside } = await folders();
    await symlink(join(outside, "secret.png"), join(work, "shots", "link.png"));
    await symlink(outside, join(work, "escape"));
    await expect(readShowImageFile({ path: "shots/link.png" }, work)).rejects.toThrow(
      /inside your working folder/,
    );
    await expect(readShowImageFile({ path: "escape/secret.png" }, work)).rejects.toThrow(
      /inside your working folder/,
    );
  });

  it("refuses a file swapped for a symlink to outside after the path was checked", async () => {
    const { work, outside, png } = await folders();
    await writeFile(join(outside, "secret.png"), Buffer.concat([png, Buffer.from("secret")]));
    const swap = async () => {
      await rm(join(work, "shots", "login.png"));
      await symlink(join(outside, "secret.png"), join(work, "shots", "login.png"));
    };
    await expect(
      readShowImageFile({ path: "shots/login.png" }, work, undefined, swap),
    ).rejects.toThrow("Could not show the image. The file must be inside your working folder.");
  });

  it("refuses a parent folder swapped for a symlink to outside after the path was checked", async () => {
    const { base, work, outside, png } = await folders();
    await writeFile(join(outside, "login.png"), png);
    const swap = async () => {
      await rename(join(work, "shots"), join(base, "moved"));
      await symlink(outside, join(work, "shots"));
    };
    await expect(
      readShowImageFile({ path: join(work, "shots", "login.png") }, work, undefined, swap),
    ).rejects.toThrow("Could not show the image. The file must be inside your working folder.");
  });

  it("refuses a file removed after the path was checked", async () => {
    const { work } = await folders();
    const remove = () => rm(join(work, "shots", "login.png"));
    await expect(
      readShowImageFile({ path: "shots/login.png" }, work, undefined, remove),
    ).rejects.toThrow("Could not show the image. There is no file at that path.");
  });

  it("refuses an oversized file before reading it, and bad arguments", async () => {
    const { work } = await folders();
    await writeFile(join(work, "big.png"), Buffer.alloc(SHOWN_IMAGE_LIMITS.sourceBytes + 1));
    await expect(readShowImageFile({ path: "big.png" }, work)).rejects.toThrow(/larger than 5 MiB/);
    await expect(readShowImageFile(null, work)).rejects.toThrow(/Give the file as path/);
    await expect(readShowImageFile({ path: "" }, work)).rejects.toThrow(/Give the file as path/);
    await expect(readShowImageFile({ path: "a.png", url: "x" }, work)).rejects.toThrow(
      /only path and caption/,
    );
    await expect(readShowImageFile({ path: "a.png", caption: 3 }, work)).rejects.toThrow(
      /caption as text/,
    );
  });
});

describe("callShowImage", () => {
  it("shows the file in the run and returns only a short text", async () => {
    const { work, png } = await folders();
    const show = vi.fn(async () => {});
    const result = await callShowImage(
      "code60_show_image",
      { path: "shots/login.png", caption: "After the fix" },
      context(work, show),
    );
    expect(result).toEqual({
      content: [{ type: "text", text: SHOWN_IMAGE_RESULT }],
      isError: false,
    });
    expect(show).toHaveBeenCalledWith(png, "After the fix");
    expect(JSON.stringify(result)).not.toContain(png.toString("base64").slice(0, 16));
  });

  it("reports a refusal to the agent as an error result", async () => {
    const { work } = await folders();
    await writeFile(join(work, "notes.png"), "plain text named like an image");
    const show = vi.fn(async () => {
      throw new Error("internal detail");
    });
    expect(
      await callShowImage("code60_show_image", { path: "../x.png" }, context(work, show)),
    ).toEqual({
      content: [{ type: "text", text: "Could not show the image. The path cannot contain '..'." }],
      isError: true,
    });
    // Errors that are not Code60's own refusals never leak their detail.
    expect(
      (await callShowImage("code60_show_image", { path: "notes.png" }, context(work, show)))
        .content[0]?.text,
    ).toBe("Could not show the image.");
    expect(
      (await callShowImage("code60_show_image", { path: "notes.png" }, context(work))).content[0]
        ?.text,
    ).toBe("Could not show the image. Images cannot be shown in this chat.");
    expect((await callShowImage("other", {}, context(work, show))).isError).toBe(true);
  });
});

it("offers the tool on its own server for each session and revokes it on close", async () => {
  expect(showImageResources(undefined)).toBeUndefined();
  const revoke = vi.fn(async () => {});
  let exposed: Parameters<NonNullable<Parameters<typeof showImageResources>[0]>>[0] | undefined;
  const factory = showImageResources(async (input) => {
    exposed = input;
    return {
      descriptor: { name: input.id, url: "http://127.0.0.1/mcp", type: "http", headers: [] },
      revoke,
    };
  });
  const { work } = await folders();
  const resources = await factory?.(context(work));
  expect(exposed?.id).toBe("code60-images");
  expect(exposed?.tools.map((tool) => tool.name)).toEqual(["code60_show_image"]);
  expect(resources?.servers).toHaveLength(1);
  const result = (await exposed?.call(
    "code60_show_image",
    { path: "https://example.com/a.png" },
    new AbortController().signal,
  )) as { isError: boolean };
  expect(result.isError).toBe(true);
  await resources?.close();
  expect(revoke).toHaveBeenCalledOnce();
});
