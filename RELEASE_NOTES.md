# Code60 v1.0.0-alpha.28

**Before you upgrade**, check the two downgrade limits under Compatibility. Older versions cannot read a review after its next save or an assistant list with campaign side chats.

## Providers and conversations

- Change the primary provider in **Settings → Providers** while agents work. New chats use the new default. Work in progress keeps its provider.
- If a provider cannot start, requires sign-in or reports a usage limit, Code60 tries the next provider for conversation summaries and memory updates. The chat keeps its provider.
- Long conversations now fit the summary limit more reliably. Relay keeps history across Undo and provider changes when mail arrives late.

## Campaigns and reviews

- Open **Side Chats** in a campaign to work on a separate question. Select the campaign header to open its manager chat.
- Agents can check who holds worker slots, explain why a worker waits and read full worker reports.
- Project chats and Relay add review revisions only when files or capture errors change. The list skips empty revisions, keeps **Changes reverted** entries and numbers the rest from 1.
- Pull request details show the source and target branches, check results and review status together.

## Workspace

- The Workspace dialog takes less space. The prompt stays in view as you scroll through a response.
- Search keeps the tab you choose when you double-click. In Safari, confirming a character during text entry leaves the dialog open.

## Compatibility

- **Breaking downgrade for `review-store` (format 1 to 2).** Opening a review leaves its format alone. After the next save, older versions cannot open that review.
  Code60 keeps a private copy of the previous metadata beside the review as `<review-id>.v1`. That copy excludes later work.
  Format 2 removes the 100-revision limit and keeps the 16 MiB record limit. Revision IDs, file contents and feedback references stay intact.
- **Breaking downgrade for `custom-agents` (format 5 to 6).** When a campaign has a side chat, Code60 writes the assistant list in format 6. Older versions cannot read that list.
- **`product`** advances from `1.0.0-alpha.27` to `1.0.0-alpha.28`. The version change itself preserves compatibility.
- **`prompts`** adds fingerprints for campaign side chats and worker slot information and updates the assistant tool instructions. These changes preserve compatibility.
