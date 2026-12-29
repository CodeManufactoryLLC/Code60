# Unreleased

Project chat and Relay now save a review revision only when files or capture errors change. A first capture with no files or errors creates no revision. Finishing a worker can still integrate its changes even when the revision stays the same.

## Compatibility

**Breaking downgrade for `review-store` (format 1 to 2).** Older Code60 builds cannot load a review once this build saves it. Opening a format 1 review leaves it unchanged. On its next save, Code60 keeps a private copy of the previous metadata as `<review-id>.v1` beside the review. That copy excludes later work.

Format 2 stores the latest worker snapshots and outcomes separately from the revision history. It removes the 100-revision limit and keeps the 16 MiB record limit. Existing revision IDs, file contents and feedback references stay intact.
