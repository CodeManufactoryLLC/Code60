import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import {
  attachmentKey,
  attachmentLabel,
  ChatDraft,
  chatDraftKey,
  MAX_SAVED_ATTACHMENTS_LENGTH,
  useChatDraft,
} from "./chat-draft.js";

const attachment = {
  reference: {
    reviewId: "b6555384-79d3-4e54-98ba-a1b262c1a6d1",
    revisionId: "73810d58-9e5c-4ad7-af25-930a42df1330",
    fileKey: "opaque",
    side: "modified" as const,
    start: 2,
    end: 4,
  },
  label: "file.ts:2-4 (modified)",
};

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
describe("conversation drafts", () => {
  const image = {
    kind: "image",
    name: "capture.png",
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  } as const;
  it("isolates submitted screenshots from newer edits before and after acceptance and reload", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    draft.edit("caption");
    draft.attach(image);
    draft.attach(attachment);
    const finish = draft.submitImages(draft.sent());
    expect(draft.sent()).toMatchObject({ text: "", attachments: [] });
    draft.edit("next message");
    draft.attach({ kind: "file", name: "next.txt", text: "new" });
    const next = draft.sent();
    expect(next.attachments).toEqual([{ kind: "file", name: "next.txt", text: "new" }]);
    expect(new ChatDraft("key", saved).snapshot()).toMatchObject({
      text: "next message",
      attachments: next.attachments,
      unsent: [{ text: "caption", attachments: [image, attachment] }],
    });
    finish(true);
    expect(saved.getItem("key:imageSends")).toBeNull();
    expect(draft.sent().attachments).toEqual(next.attachments);
    expect(new ChatDraft("key", saved).snapshot()).toMatchObject({
      text: "next message",
      attachments: next.attachments,
    });
    expect(saved.getItem("key:references")).not.toContain(image.data);
  });
  it("offers interrupted images for explicit recovery or discard after reload", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    draft.attach(image);
    draft.edit("first");
    const finish = draft.submitImages(draft.sent());
    draft.attach(image);
    draft.edit("second");
    draft.submitImages(draft.sent());
    draft.dispose();
    const reopened = new ChatDraft("key", saved);
    finish(true);
    expect(reopened.sent()).toMatchObject({ text: "", attachments: [] });
    const [first, second] = reopened.snapshot().unsent ?? [];
    if (!first || !second) throw new Error("Missing interrupted submissions");
    expect(first.text).toBe("first");
    expect(second.text).toBe("second");
    reopened.recoverImages(first, true);
    reopened.recoverImages(second);
    expect(new ChatDraft("key", saved).sent()).toMatchObject({
      text: "second",
      attachments: [image],
    });
    expect(saved.getItem("key:imageSends")).toBeNull();
  });
  it("returns refused images without attaching them to a concurrent follow-up", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    draft.edit("caption");
    draft.attach(image);
    draft.submitImages(draft.sent())(false);
    expect(new ChatDraft("key", saved).snapshot()).toMatchObject({
      text: "caption",
      attachments: [image],
    });
    const sent = draft.sent();
    const finish = draft.submitImages(sent);
    draft.edit("next message");
    finish(false);
    draft.recoverImages(sent);
    expect(draft.sent()).toMatchObject({ text: "next message", attachments: [] });
    expect(draft.snapshot().unsent).toEqual([sent]);
    draft.clear(draft.sent());
    draft.recoverImages(sent);
    expect(draft.sent()).toMatchObject({ text: "caption", attachments: [image] });
    expect(draft.snapshot().unsent).toEqual([]);
  });
  it("reloads an unsent screenshot, ignores duplicates and removes only the selected attachment", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    draft.attach(attachment);
    expect(draft.attach(image)).toEqual({ ok: true });
    expect(draft.attach({ ...image, name: "copy.png" })).toEqual({ ok: true, duplicate: true });
    const reloaded = new ChatDraft("key", saved);
    expect(reloaded.snapshot().attachments).toEqual([attachment, image]);
    reloaded.remove(1);
    expect(new ChatDraft("key", saved).snapshot().attachments).toEqual([attachment]);
    expect(saved.getItem("key:references")).not.toContain(image.data);
  });
  it("keeps the Relay draft owner stable as its conversation identity appears", () => {
    const beforeConnection = {
      kind: "relay",
      run: { id: "relay-run" } as NonNullable<OrchestrationChat["run"]>,
    } as OrchestrationChat;
    const afterConnection = {
      ...beforeConnection,
      conversationId: "relay-conversation",
    };

    expect(chatDraftKey(beforeConnection)).toBe("code60.orchestrationDraft:relay");
    expect(chatDraftKey(afterConnection)).toBe(chatDraftKey(beforeConnection));
  });

  it("keeps custom drafts separate from Relay and each other across connection hydration", () => {
    const relay = { kind: "relay" } as OrchestrationChat;
    const reviewer = { ...relay, customAgentId: "reviewer" };
    const writer = { ...relay, customAgentId: "writer" };
    const owners = [relay, reviewer, writer];
    const keys = owners.map(chatDraftKey);
    expect(new Set(keys).size).toBe(3);
    const saved = storage();
    for (const [index, chat] of owners.entries()) {
      const key = chatDraftKey(chat);
      const draft = new ChatDraft(key, saved);
      draft.edit(`Draft ${index}`);
      draft.attach(attachment);
      const hydrated = { ...chat, conversationId: `conversation-${index}` };
      expect(chatDraftKey(hydrated)).toBe(key);
      expect(new ChatDraft(chatDraftKey(hydrated), saved).snapshot()).toMatchObject({
        text: `Draft ${index}`,
        attachments: [attachment],
      });
    }
    const reviewerDraft = new ChatDraft(chatDraftKey(reviewer), saved);
    reviewerDraft.clear(reviewerDraft.sent());
    expect(new ChatDraft(chatDraftKey(relay), saved).snapshot().text).toBe("Draft 0");
    expect(new ChatDraft(chatDraftKey(writer), saved).snapshot().text).toBe("Draft 2");
  });

  it("keeps pinned code references across reload and removes them only after a matching Send", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    draft.edit("Keep my correction.");
    draft.attach(attachment);
    const loaded = new ChatDraft("key", saved);
    expect(loaded.snapshot()).toMatchObject({
      text: "Keep my correction.",
      attachments: [attachment],
    });
    loaded.clear(loaded.sent());
    expect(new ChatDraft("key", saved).snapshot()).toMatchObject({ text: "", attachments: [] });
  });
  it("preserves source text but rejects malformed saved references", () => {
    const saved = storage();
    saved.setItem("key", "Keep this.");
    saved.setItem(
      "key:references",
      JSON.stringify([{ ...attachment, reference: { ...attachment.reference, end: 1 } }]),
    );
    const draft = new ChatDraft("key", saved);
    expect(draft.snapshot()).toMatchObject({ text: "Keep this.", attachments: [] });
    expect(draft.snapshot().storageError).toContain("could not be saved");
  });
  it("adds and removes exact references without replacing or sending a draft", () => {
    const draft = new ChatDraft("key", storage());
    draft.edit("Please adjust this.");
    expect(draft.attach(attachment)).toEqual({ ok: true });
    expect(draft.attach(attachment)).toEqual({ ok: true, duplicate: true });
    expect(draft.sent()).toMatchObject({ text: "Please adjust this.", attachments: [attachment] });
    const sent = draft.sent();
    draft.remove(0);
    draft.clear(sent);
    expect(draft.snapshot().text).toBe("Please adjust this.");
    expect(draft.snapshot().attachments).toEqual([]);
  });
  it("reports typed failure reasons when disposed or at the 8-attachment cap", () => {
    const draft = new ChatDraft("key", storage());
    for (let i = 1; i <= 8; i++) {
      expect(
        draft.attach({
          ...attachment,
          reference: { ...attachment.reference, start: i, end: i },
        }),
      ).toEqual({ ok: true });
    }
    expect(
      draft.attach({
        ...attachment,
        reference: { ...attachment.reference, start: 9, end: 9 },
      }),
    ).toEqual({ ok: false, reason: "limit-reached", limit: 8 });
    draft.dispose();
    expect(draft.attach(attachment)).toEqual({ ok: false, reason: "not-open" });
  });
  it("restores the original request only to the confirmed draft version, never resending", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    draft.edit("unsent");
    draft.attach(attachment);
    expect(draft.restore(draft.sent(), "Original request")).toBe(true);
    expect(draft.snapshot()).toMatchObject({ text: "Original request", attachments: [] });
    expect(saved.getItem("key")).toBe("Original request");
    const sent = draft.sent();
    draft.edit("newer");
    expect(draft.restore(sent, "stale")).toBe(false);
    expect(draft.snapshot().text).toBe("newer");
  });
  it("retains exact source, uses existing per-role keys, and clears only a successful sent version", () => {
    const saved = storage();
    const orchestrator = new ChatDraft("code60.orchestrationDraft:a", saved);
    const worker = new ChatDraft("code60.workerDraft:a", saved);
    const off = orchestrator.subscribe(vi.fn());
    orchestrator.edit("  hello\n\n");
    worker.edit("worker");
    const sent = orchestrator.sent();
    expect(sent.text).toBe("  hello\n\n");
    expect(new ChatDraft("code60.orchestrationDraft:a", saved).snapshot().text).toBe(sent.text);
    orchestrator.clear(sent);
    expect(orchestrator.snapshot().text).toBe("");
    expect(saved.getItem("code60.orchestrationDraft:a")).toBeNull();
    expect(worker.snapshot().text).toBe("worker");
    off();
  });
  it("returns original exact code references with the request and preserves newer attachments", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    expect(draft.restore(draft.sent(), "Original correction", [attachment.reference])).toBe(true);
    expect(draft.snapshot().attachments[0]).toMatchObject({ reference: attachment.reference });
    expect(new ChatDraft("key", saved).snapshot().attachments).toEqual(
      draft.snapshot().attachments,
    );
    const sent = draft.sent();
    draft.attach({ ...attachment, reference: { ...attachment.reference, start: 1 } });
    expect(draft.restore(sent, "Stale", [])).toBe(false);
    expect(draft.snapshot().attachments).toHaveLength(2);
  });
  it("reloads a full list of worst-case escaped files and fields at their limits", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    const label = "\u001b".repeat(8192);
    draft.attach({ label, reference: { ...attachment.reference, fileKey: label } });
    for (let index = 1; index < 8; index++)
      draft.attach({ kind: "file", name: `${index}.log`, text: "\u001b".repeat(8000) });
    expect(draft.snapshot().storageError).toBe("");
    const loaded = new ChatDraft("key", saved).snapshot();
    expect(loaded.storageError).toBe("");
    expect(loaded.attachments).toEqual(draft.snapshot().attachments);
  });
  it("warns when attachments are saved, not after reload, if reload would refuse them", () => {
    const saved = storage();
    saved.setItem("key:references", "stale");
    const draft = new ChatDraft("key", saved);
    draft.attach({ ...attachment, label: "x".repeat(MAX_SAVED_ATTACHMENTS_LENGTH) });
    expect(draft.snapshot().storageError).toContain("could not be saved");
    expect(draft.snapshot().attachments).toHaveLength(1);
    expect(saved.getItem("key:references")).toBeNull();
  });
  it("does not clear later edits, even if they return to the submitted text", () => {
    const draft = new ChatDraft("key", storage());
    draft.edit("sent");
    const sent = draft.sent();
    draft.edit("later");
    draft.edit("sent");
    draft.clear(sent);
    expect(draft.snapshot().text).toBe("sent");
  });
  it("rejects completion from a disposed instance without erasing persisted or replacement drafts", () => {
    const saved = storage();
    const old = new ChatDraft("key", saved);
    old.edit("old");
    const sent = old.sent();
    old.dispose();
    const replacement = new ChatDraft("key", saved);
    replacement.edit("replacement");
    old.clear(sent);
    old.edit("late");
    expect(saved.getItem("key")).toBe("replacement");
    old.activate();
    old.clear(sent);
    expect(old.snapshot().text).toBe("old");
  });
  it("keeps the live draft and reports storage failure without failing Send", () => {
    const unavailable = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const draft = new ChatDraft("key", unavailable);
    expect(draft.snapshot().storageError).toContain("copy your draft");
    draft.edit("keep");
    expect(draft.snapshot().text).toBe("keep");
    draft.clear(draft.sent());
    expect(draft.snapshot().text).toBe("");
    expect(draft.snapshot().storageError).not.toBe("");
  });
  it("does not touch storage without an identity or erase another writer's saved text", () => {
    const saved = storage();
    const remove = vi.spyOn(saved, "removeItem");
    const anonymous = new ChatDraft("", saved);
    anonymous.edit("temporary");
    anonymous.clear(anonymous.sent());
    expect(remove).not.toHaveBeenCalled();
    const draft = new ChatDraft("key", saved);
    draft.edit("sent");
    const sent = draft.sent();
    saved.setItem("key", "newer external value");
    draft.clear(sent);
    expect(saved.getItem("key")).toBe("newer external value");
  });
  it("keeps attached files with references under one limit across reload, Remove and Send", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    const file = { kind: "file" as const, name: "notes.md", text: "body" };
    expect(draft.attach(file)).toEqual({ ok: true });
    expect(draft.attach({ ...file })).toEqual({ ok: true, duplicate: true });
    expect(draft.attach(attachment)).toEqual({ ok: true });
    expect(draft.room()).toBe(6);
    expect(attachmentLabel(file)).toBe("notes.md");
    expect(attachmentLabel(attachment)).toBe(attachment.label);
    expect(attachmentKey(file)).not.toBe(attachmentKey({ ...file, text: "other" }));
    for (let i = 0; i < 6; i++) draft.attach({ ...file, name: `${i}.md` });
    expect(draft.room()).toBe(0);
    expect(draft.attach({ ...file, name: "9.md" })).toEqual({
      ok: false,
      reason: "limit-reached",
      limit: 8,
    });
    expect(new ChatDraft("key", saved).snapshot().attachments).toEqual(
      draft.snapshot().attachments,
    );
    draft.remove(0);
    expect(new ChatDraft("key", saved).snapshot().attachments).not.toContainEqual(file);
    const sent = draft.sent();
    draft.clear(sent);
    expect(saved.getItem("key:references")).toBeNull();
  });
  it("loads legacy saved references and drops invalid saved files without losing text", () => {
    const saved = storage();
    saved.setItem("key", "Keep this.");
    saved.setItem("key:references", JSON.stringify([attachment]));
    expect(new ChatDraft("key", saved).snapshot().attachments).toEqual([attachment]);
    for (const bad of [
      { kind: "file", name: "a/b.md", text: "x" },
      { kind: "file", name: "a.md", text: "" },
      { kind: "other", ...attachment },
    ]) {
      saved.setItem("key:references", JSON.stringify([bad]));
      expect(new ChatDraft("key", saved).snapshot()).toMatchObject({
        text: "Keep this.",
        attachments: [],
        storageError: expect.stringContaining("Draft could not be saved"),
      });
    }
  });
  it("restores attached files from an undone request", () => {
    const saved = storage();
    const draft = new ChatDraft("key", saved);
    const files = [{ name: "a.md", text: "a" }];
    expect(draft.restore(draft.sent(), "", [attachment.reference], files)).toBe(true);
    expect(draft.snapshot().attachments).toEqual([
      expect.objectContaining({ reference: attachment.reference }),
      { kind: "file", name: "a.md", text: "a" },
    ]);
  });
});

describe("files read for a shared draft", () => {
  const image = {
    kind: "image",
    name: "capture.png",
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  } as const;
  it("shows reading to every view and attaches the read to the draft it was added to", () => {
    const draft = new ChatDraft("key");
    draft.edit("caption");
    const read = draft.beginRead();
    expect(draft.snapshot().reading).toBe(true);
    draft.edit("caption, edited");
    read.finish();
    read.finish();
    expect(draft.snapshot().reading).toBe(false);
    expect(read.current()).toBe(true);
    expect(read.orphaned()).toBe(false);
  });
  it("never lets a read join the next message once its own was sent without it", () => {
    const draft = new ChatDraft("key");
    draft.edit("caption");
    const early = draft.beginRead();
    const sent = draft.sent();
    const late = draft.beginRead();
    draft.clear(sent);
    expect(early.current()).toBe(false);
    expect(early.orphaned()).toBe(true);
    expect(late.current()).toBe(true);
    early.finish();
    expect(draft.snapshot().reading).toBe(true);
    late.finish();
    draft.notify(["capture.png was not attached."]);
    draft.notify(["capture.png was not attached."]);
    expect(draft.snapshot().notices).toEqual(["capture.png was not attached."]);
    draft.dismissNotices();
    expect(draft.snapshot().notices).toEqual([]);
    draft.attach(image);
    const pending = draft.beginRead();
    draft.submitImages(draft.sent());
    expect(pending.orphaned()).toBe(true);
    draft.dispose();
    expect(pending.orphaned()).toBe(false);
  });
  it("offers an image send whose outcome is unknown for checked recovery, not as a draft", () => {
    const draft = new ChatDraft("key");
    draft.edit("caption");
    draft.attach(image);
    const sent = draft.sent();
    const finish = draft.submitImages(sent);
    finish("unknown");
    expect(draft.snapshot()).toMatchObject({ text: "", attachments: [] });
    expect(draft.snapshot().unsent).toEqual([expect.objectContaining({ text: "caption" })]);
  });
});

const discardedDraftKey = "code60.orchestrationDraft:discarded-render";
function Draft() {
  return createElement("p", null, useChatDraft(discardedDraftKey).draft);
}

describe("shared drafts", () => {
  it("keeps nothing from a render that never committed", () => {
    // Server rendering runs render and memo but never effects, like a discarded render.
    const saved = storage();
    vi.stubGlobal("window", {});
    vi.stubGlobal("sessionStorage", saved);
    const key = discardedDraftKey;
    try {
      saved.setItem(key, "first");
      expect(renderToStaticMarkup(createElement(Draft))).toBe("<p>first</p>");
      saved.setItem(key, "second");
      // A draft left behind by the first render would still show its stale text.
      expect(renderToStaticMarkup(createElement(Draft))).toBe("<p>second</p>");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
