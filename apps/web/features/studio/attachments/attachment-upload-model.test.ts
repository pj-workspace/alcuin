import assert from "node:assert/strict";
import test from "node:test";

import type { AttachmentResource } from "@alcuin/contracts";

import {
  attachmentDigest,
  attachmentSources,
  readyAttachmentResources,
  validateReadyAttachment,
  attachmentUploadReducer,
  classifyAttachment,
  createAttachmentDraftStore,
  validateAttachmentFiles,
} from "./attachment-upload-model.ts";
import { createComposerDraftStore } from "../composer-draft-store.ts";
import { isPreviewableText, PREVIEW_BYTES, readTextPreview } from "./text-preview-model.ts";
import type { ComposerAttachment } from "./types.ts";

function draft(file: File, kind: "image" | "document"): ComposerAttachment {
  return {
    localId: "local_1", uploadId: "upload_1", file, kind, name: file.name,
    mediaType: file.type, sizeBytes: file.size, status: "queued", objectUrl: null,
    resource: null, error: null,
  };
}

test("validates the four supported image/document families and limits", () => {
  const image = new File(["image"], "map.png", { type: "image/png" });
  const pdf = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
  const svg = new File(["svg"], "unsafe.svg", { type: "image/svg+xml" });
  const disguisedSvg = new File(["svg"], "unsafe.png", { type: "image/svg+xml" });
  const mismatchedImage = new File(["jpeg"], "mismatch.png", { type: "image/jpeg" });
  const mismatchedDocument = new File(["pdf"], "mismatch.docx", { type: "application/pdf" });
  const extensionOnly = new File(["markdown"], "notes.md");
  assert.equal(classifyAttachment(image), "image");
  assert.equal(classifyAttachment(pdf), "document");
  assert.equal(classifyAttachment(svg), null);
  assert.equal(classifyAttachment(disguisedSvg), null, "an explicit unsupported MIME must not be overridden by the extension");
  assert.equal(classifyAttachment(mismatchedImage), null, "an explicit MIME must match the filename extension");
  assert.equal(classifyAttachment(mismatchedDocument), null, "document MIME and filename extension must agree");
  assert.equal(classifyAttachment(extensionOnly), "document", "extension fallback is allowed only when MIME is absent");
  const result = validateAttachmentFiles([image, pdf, svg, disguisedSvg], []);
  assert.deepEqual(result.accepted.map((item) => item.kind), ["image", "document"]);
  assert.deepEqual(result.issues, ["unsupported_type"]);
});

test("enforces count, per-file, and total byte boundaries", () => {
  const sized = (name: string, type: string, size: number) => {
    const file = new File(["x"], name, { type });
    Object.defineProperty(file, "size", { value: size });
    return file;
  };
  const oversizedImage = sized("large.png", "image/png", 5 * 1024 * 1024 + 1);
  assert.deepEqual(validateAttachmentFiles([oversizedImage], []).issues, ["too_large"]);
  const documents = [1, 2, 3].map((index) => sized(`doc-${index}.pdf`, "application/pdf", 7 * 1024 * 1024));
  const total = validateAttachmentFiles(documents, []);
  assert.equal(total.accepted.length, 2);
  assert.deepEqual(total.issues, ["total_too_large"]);
  const existing = [1, 2, 3, 4].map((index) => draft(sized(`image-${index}.png`, "image/png", 10), "image"));
  assert.deepEqual(validateAttachmentFiles([sized("fifth.png", "image/png", 10)], existing).issues, ["too_many"]);
});

test("tracks real queued, processing, ready, retry, and removal states", () => {
  const file = new File(["report"], "brief.md", { type: "text/markdown" });
  const item = draft(file, "document");
  let state = attachmentUploadReducer([], { type: "queued", attachments: [item] });
  state = attachmentUploadReducer(state, { type: "started", localId: item.localId, phase: "processing" });
  assert.equal(state[0]?.status, "processing");
  state = attachmentUploadReducer(state, { type: "failed", localId: item.localId, message: "parse failed" });
  assert.equal(state[0]?.status, "error");
  state = attachmentUploadReducer(state, { type: "retry", localId: item.localId });
  assert.equal(state[0]?.status, "queued");
  const resource = {
    id: "att_1", workspace_id: "ws_1", kind: "document", name: "brief.md",
    media_type: "text/markdown", size_bytes: file.size, status: "ready",
    document: { format: "markdown", extracted_chars: 6 },
    created_at: "2026-08-29T00:00:00Z", expires_at: "2026-08-29T01:00:00Z",
  } satisfies AttachmentResource;
  state = attachmentUploadReducer(state, { type: "ready", localId: item.localId, resource });
  assert.equal(state[0]?.resource?.id, "att_1");
  state = attachmentUploadReducer(state, { type: "removed", localId: item.localId });
  assert.deepEqual(state, []);
});

test("in-flight uploads follow first-thread promotion and acceptance clears only submitted resources", () => {
  const drafts = createAttachmentDraftStore();
  const file = new File(["report"], "brief.md", { type: "text/markdown" });
  const first = draft(file, "document");
  const second = { ...first, localId: "local_2", uploadId: "upload_2" };
  drafts.update("new", { type: "queued", attachments: [first] });
  drafts.promote("new", "thread-A");
  drafts.update("new", { type: "queued", attachments: [second] });
  assert.equal(drafts.ownerOf(first.localId), "thread-A");
  assert.equal(drafts.ownerOf(second.localId), "new");
  assert.equal(drafts.get("thread-B").length, 0);
  const resource = {
    id: "att_1", workspace_id: "ws_1", kind: "document", name: file.name,
    media_type: file.type, size_bytes: file.size, status: "ready",
    document: { format: "markdown", extracted_chars: file.size },
    created_at: "2026-08-29T00:00:00Z", expires_at: "2026-08-29T01:00:00Z",
  } satisfies AttachmentResource;
  drafts.update("thread-A", { type: "ready", localId: first.localId, resource });
  drafts.update("thread-A", { type: "queued", attachments: [{ ...second, localId: "local_3", uploadId: "upload_3" }] });
  const newDraft = drafts.get("new");
  drafts.clearAccepted("thread-A", [resource.id]);
  assert.deepEqual(drafts.get("thread-A").map((item) => item.localId), ["local_3"]);
  assert.equal(drafts.get("new"), newDraft);
  assert.equal(drafts.ownerOf(first.localId), undefined);
});

test("projects ordered recovery metadata and checks restored files against tray limits", () => {
  const file = new File(["bytes"], "brief.md", { type: "text/markdown" });
  const pending = draft(file, "document");
  const resource: AttachmentResource = {
    id: "att_1", workspace_id: "ws_1", kind: "document", name: file.name,
    media_type: file.type, size_bytes: file.size, status: "ready",
    created_at: "2026-08-29T00:00:00Z", expires_at: "2026-08-29T01:00:00Z",
  };
  const ready = { ...pending, file: null, resource, sha256: "ab".repeat(32), status: "ready" as const };
  assert.deepEqual(attachmentSources([pending, ready]), [
    { name: file.name }, { name: file.name, attachment_id: resource.id, sha256: ready.sha256 },
  ]);
  assert.equal(validateReadyAttachment(resource, []), null);
  assert.equal(validateReadyAttachment(resource, [ready, pending, pending, pending]), null);
  assert.equal(validateReadyAttachment(resource, [pending, pending, pending, pending]), "too_many");
  assert.deepEqual(attachmentSources([{ ...ready, sha256: "invalid" }]), [{ name: file.name, attachment_id: resource.id }]);
  assert.equal(validateReadyAttachment({ ...resource, size_bytes: -1 }, []), "unsupported_type");
  assert.equal(validateReadyAttachment({ ...resource, size_bytes: 8 * 1024 * 1024 + 1 }, []), "too_large");
  const image = { ...resource, kind: "image" as const, media_type: "image/png", name: "image.png" };
  assert.equal(validateReadyAttachment(image, []), null);
  assert.equal(validateReadyAttachment({ ...image, size_bytes: 5 * 1024 * 1024 + 1 }, []), "too_large");
  assert.equal(validateReadyAttachment(image, [{ ...pending, sizeBytes: 20 * 1024 * 1024 }]), "total_too_large");
});

test("hashes the original file bytes locally for manually reattached content", async () => {
  assert.equal(await attachmentDigest(new Blob(["abc"])), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("a later retry restores original tray and send order ahead of newly added attachments", () => {
  const pointer = (id: string) => ({ kind: "file" as const, name: "same.txt", attachment_id: id });
  let saved = JSON.stringify({ text: "", mode: "chat", sources: [pointer("a"), pointer("b")] });
  const scope = "draft";
  const composer = createComposerDraftStore(() => ({
    getItem: () => saved,
    setItem: (_, value) => { saved = value; },
    removeItem: () => { saved = ""; },
  }));
  const tray = createAttachmentDraftStore();
  function insert(id: string, index?: number) {
    const file = new File(["x"], "same.txt", { type: "text/plain" });
    const resource: AttachmentResource = { id, workspace_id: "ws", kind: "document", name: file.name,
      media_type: file.type, size_bytes: file.size, status: "ready", created_at: "", expires_at: "" };
    const item: ComposerAttachment = { ...draft(file, "document"), resource, localId: id, status: "ready" };
    tray.update(scope, { type: "queued", attachments: [item], index });
    composer.setAttachments(scope, attachmentSources(tray.get(scope)));
  }
  insert("new");
  insert("b", composer.attachmentInsertionIndex(scope, pointer("b")));
  assert.deepEqual(composer.read(scope).missingPointers, [pointer("a")]);
  assert.deepEqual(tray.get(scope).map((item) => item.localId), ["b", "new"]);
  insert("a", composer.attachmentInsertionIndex(scope, pointer("a")));
  assert.deepEqual(composer.read(scope).missingPointers, []);
  assert.deepEqual(readyAttachmentResources(tray.get(scope)).map(({ id }) => id), ["a", "b", "new"]);
  assert.deepEqual(JSON.parse(saved).sources, [pointer("a"), pointer("b"), pointer("new")]);
});

test("only plain-text and Markdown documents offer a literal preview", () => {
  assert.ok(isPreviewableText({ name: "NOTES.MD", mediaType: "text/plain; charset=utf-8" }));
  assert.ok(isPreviewableText({ name: "draft.markdown", mediaType: "text/x-markdown" }));
  assert.ok(isPreviewableText({ name: "draft.txt", mediaType: "" }));
  assert.equal(isPreviewableText({ name: "notes.pdf", mediaType: "text/plain" }), false);
  assert.equal(isPreviewableText({ name: "notes.md", mediaType: "text/html" }), false);
});

test("text previews preserve literal lines and truncate only at complete UTF-8 characters", async () => {
  const source = "# 你好\r\n<script>alert(1)</script>\n";
  assert.deepEqual(await readTextPreview(new Blob([source])), { text: source, truncated: false });
  const prefix = "a".repeat(PREVIEW_BYTES - 1);
  assert.deepEqual(await readTextPreview(new Blob([prefix, "好"])), { text: prefix, truncated: true });
  assert.deepEqual(await readTextPreview(new Blob([prefix, "b"])), { text: prefix + "b", truncated: false });
});

test("partial content drops an incomplete UTF-8 suffix even when the server already bounded the bytes", async () => {
  const blob = new Blob([new TextEncoder().encode("一二三").slice(0, -1)]);
  assert.deepEqual(await readTextPreview(blob, true), { text: "一二", truncated: true });
});
