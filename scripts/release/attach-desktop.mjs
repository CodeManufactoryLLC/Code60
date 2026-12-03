// Attaches the desktop packages an accepted Desktop packages run (L2) built and tested to the
// draft GitHub release for a tag (.github/workflows/attach-desktop.yml). It rebuilds nothing,
// never touches a published release, and writes the release body only when it creates the draft.
//
//   node scripts/release/attach-desktop.mjs find    -> writes run=<id> to GITHUB_OUTPUT
//   node scripts/release/attach-desktop.mjs attach  -> uploads release/desktop-assets/*
import { appendFile, readFile } from "node:fs/promises";
import { candidate, github, releases, versionOf } from "./common.mjs";
import {
  acceptedDesktopRun,
  CHECKSUMS,
  checksumFile,
  checksumTable,
  collectDesktopAssets,
  desktopReleaseBody,
} from "./desktop-assets.mjs";

const DIRECTORY = "release/desktop-assets";
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

const command = process.argv[2];
const tag = process.env.RELEASE_TAG || "";
const sha = process.env.RELEASE_SHA || "";
versionOf(tag);
if (!/^[a-f\d]{40}$/.test(sha)) throw new Error("RELEASE_SHA must be the validated release commit");

if (command === "find") {
  const { workflow_runs: runs } = await github(
    `/actions/workflows/desktop.yml/runs?head_sha=${sha}&branch=main&per_page=100`,
  );
  const run = acceptedDesktopRun(runs, sha);
  // The id comes from the API; only a plain number may reach GITHUB_OUTPUT, so a crafted value
  // cannot add lines that set other step outputs.
  if (!Number.isSafeInteger(run.id) || run.id <= 0) throw new Error("The run has no valid id");
  await appendFile(process.env.GITHUB_OUTPUT, `run=${Number(run.id)}\n`);
  console.log(`Accepted Desktop packages run ${run.id} (${run.html_url}) for ${tag} at ${sha}.`);
} else if (command === "attach") {
  await attach();
} else {
  throw new Error("Usage: attach-desktop.mjs find|attach");
}

async function attach() {
  const run = process.env.DESKTOP_RUN || "";
  if (!/^\d+$/.test(run)) throw new Error("DESKTOP_RUN must be the accepted run id");
  const repository = process.env.GITHUB_REPOSITORY;
  const { prerelease } = versionOf(tag);
  const assets = await collectDesktopAssets(DIRECTORY, tag);
  const sums = Buffer.from(checksumFile(assets));

  // Refuses a published release and a draft made for another commit (common.mjs).
  let release = (await releases()).find((item) => item.tag_name === tag);
  candidate(tag, release, sha);
  if (!release) {
    release = await github("/releases", {
      method: "POST",
      body: JSON.stringify({
        tag_name: tag,
        target_commitish: sha,
        name: `Code60 ${tag}`,
        body: desktopReleaseBody({ tag, sha, repository, run, assets }),
        draft: true,
        prerelease,
      }),
    });
    console.log(`Created draft release ${release.html_url}.`);
  }

  const files = [
    ...assets.map(({ name, path, size }) => ({ name, path, size })),
    { name: CHECKSUMS, data: sums, size: sums.length },
  ];
  const names = new Set(files.map((file) => file.name));
  // A draft can hold files from an earlier attempt; replace only the ones this run attaches.
  const fresh = await github(`/releases/${release.id}`);
  if (!fresh.draft || fresh.target_commitish !== sha)
    throw new Error("The release is no longer a draft of the release commit");
  for (const asset of fresh.assets.filter((item) => names.has(item.name)))
    await github(`/releases/assets/${asset.id}`, { method: "DELETE" });

  const upload = new URL(fresh.upload_url.split("{")[0]);
  if (upload.protocol !== "https:" || upload.hostname !== "uploads.github.com")
    throw new Error("Unexpected GitHub upload endpoint");
  for (const file of files) {
    const target = new URL(upload);
    target.searchParams.set("name", file.name);
    const response = await fetch(target, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        "Content-Type": "application/octet-stream",
      },
      body: file.data ?? (await readFile(file.path)),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Upload failed for ${file.name}: ${response.status}`);
    console.log(`Attached ${file.name} (${file.size} bytes).`);
  }

  const attached = (await github(`/releases/${release.id}`)).assets;
  for (const file of files) {
    const asset = attached.find((item) => item.name === file.name);
    if (asset?.state !== "uploaded" || asset.size !== file.size)
      throw new Error(`${file.name} is missing or incomplete on the release`);
  }
  // The summary holds only validated inputs and checksums of local files, nothing the API returned.
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `Attached ${assets.length} desktop packages from [Desktop packages run ${run}](https://github.com/${repository}/actions/runs/${run}) to the draft release for ${tag} ([releases](https://github.com/${repository}/releases)).\n\n${checksumTable(assets)}\n\nWrite the changes since the previous release, then publish the draft.\n`,
  );
}
