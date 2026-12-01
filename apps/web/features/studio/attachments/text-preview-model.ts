export const PREVIEW_BYTES = 64 * 1024;

export function isPreviewableText({ name, mediaType }: { name: string; mediaType: string }) {
  const mime = mediaType.split(";")[0].trim().toLowerCase();
  return /\.(txt|md|markdown)$/i.test(name) && ["", "text/plain", "text/markdown", "text/x-markdown"].includes(mime);
}

export async function readTextPreview(blob: Blob, remoteTruncated = false) {
  const truncated = remoteTruncated || blob.size > PREVIEW_BYTES;
  const bytes = await blob.slice(0, PREVIEW_BYTES).arrayBuffer();
  // Streaming mode holds back an incomplete UTF-8 character at the preview boundary.
  return { text: new TextDecoder().decode(bytes, { stream: truncated }), truncated };
}
