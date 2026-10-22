// Pasted screenshots → File objects. Shared by AttachmentPicker (support
// tickets) and the Weekly Insurance Check paste box, so both read the clipboard
// the same way: only image items count, each becomes screenshot-<ts>.png (type
// kept from the clipboard, PNG when it gives none).

/** Image Files found in a paste event's clipboardData (empty when none). */
export function imagesFromClipboard(clipboardData, now = Date.now()) {
  const items = clipboardData?.items;
  if (!items) return [];
  const images = [];
  for (const it of items) {
    if (it.kind === "file" && it.type?.startsWith("image/")) {
      const blob = it.getAsFile();
      if (blob) images.push(new File([blob], `screenshot-${now}.png`, { type: blob.type || "image/png" }));
    }
  }
  return images;
}
