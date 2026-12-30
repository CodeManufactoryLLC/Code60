import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pack, roots, unpack } from "../docker/server/bundle.mjs";

test("authentic archives still require supported versions and safe, unique members", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "portable-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = randomBytes(32);
  const original = join(directory, "archive");
  const alias = join(directory, "alias");
  pack(original, key, { version: 1, entries: [], roots });
  symlinkSync(original, alias);
  assert.throws(() => unpack(alias, key, () => {}), { code: "ELOOP" });
  assert.throws(() => unpack(directory, key, () => {}), /Invalid/);
  const dir = (name) => ({ type: "directory", root: "projects", name, mode: 448 });
  const link = { ...dir("link"), type: "link", target: "repo" };
  for (const [index, [version, entries]] of [
    [2, []],
    [1, [dir("../outside")]],
    [1, [dir("/etc")]],
    [1, [dir("duplicate"), dir("duplicate")]],
    [1, [link, dir("link/unsafe")]],
    [1, [{ ...link, target: "../external" }]],
    [1, [{ ...dir(".local/state/code60/github"), root: "home" }]],
  ].entries()) {
    const path = join(directory, String(index));
    pack(path, key, { version, entries, roots });
    assert.throws(() => unpack(path, key, () => {}), /Invalid|Unsafe/);
    assert.throws(() => unpack(path, randomBytes(32), () => {}), /Authentication failed/);
  }
});
