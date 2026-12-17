---
description: Build the unsigned macOS DMG for this checkout under a unique name and link to it
argument-hint: "[destination directory, default release/dmg]"
allowed-tools: Bash(bash .claude/scripts/build-dmg.sh:*), Bash(open -R:*)
---

Build the macOS desktop package for the current checkout and give the user a link to the DMG.

1. Run this from the repository root, in the background (it takes roughly 5 to 15 minutes and can
   outlast a foreground command), and wait for it to finish:

   ```bash
   bash .claude/scripts/build-dmg.sh $ARGUMENTS
   ```

   Pass the destination directory, if the user gave one, as a single quoted argument. Do not
   run the packaging steps by hand or rename the file yourself: the script owns the naming scheme
   (`Code60-<version>-<branch>-<commit>[-dirty]-<UTC time>-<arch>.dmg`), the build lock and the
   private temporary folders that keep parallel builds from colliding.

2. On success the script ends with `DMG_PATH`, `DMG_URL`, `DMG_SIZE` and `DMG_SHA256` lines. Reply
   with:
   - the DMG as a markdown link whose text is the file name and whose target is `DMG_URL`;
   - the full path in a code block, so it can be copied;
   - the size and the SHA-256;
   - one line saying the package is unsigned (ad-hoc signature only), so the first launch needs
     right-click, then Open; and a note if the name contains `-dirty`, meaning it was built with
     uncommitted changes.

   If the user asked to see the file, reveal it in Finder with `open -R "<DMG_PATH>"`.

3. On failure, show the failing step and the last lines of its output, and do not claim a DMG
   exists. Known causes:
   - "another DMG build is running in this checkout": wait for it, or build from another worktree.
   - `ENOENT` on a path containing `***` during the payload step: npm masks UUID-like folder names,
     so the payload cannot be built from an `auto-<uuid>` worktree. Say so and stop.
   - The models or the Node.js archive failed to download: the network is needed on the first
     build in a checkout.

Background: [knowledge/operations/distribution/desktop.md](../../knowledge/operations/distribution/desktop.md).
