// Dropbox Import upload helpers: turn a picked file's folder path into a stable storage key and a readable title.
// The key is deterministic (same file picked again = same key), so a repeated or resumed upload never adds a file twice.

function hash6(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0").slice(0, 6);
}

const safe = (s) => s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "x";

// relPath: "Home 17/CLIENTS/Patricia Yates/LIC 602/scan.pdf" (webkitRelativePath) or just the file name.
export function dropboxImportKey(relPath) {
  const parts = String(relPath || "").split("/").filter(Boolean);
  const name = parts.pop() || "file";
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  const dir = parts.map(safe).join("/");
  const file = `${safe(stem)}-${hash6(relPath)}${ext ? "." + safe(ext) : ""}`;
  return `inbox/${dir ? dir + "/" : ""}${file}`;
}

export function dropboxImportMeta(relPath) {
  const parts = String(relPath || "").split("/").filter(Boolean);
  const name = parts.pop() || "file";
  const folder = parts[0] || null;
  const path = parts.slice(1).join(" / ") || null;
  const where = parts.length ? parts.join(" / ") : "no folder";
  return { file_name: name, dropbox_folder: folder, dropbox_path: path, title: `${name} - ${where} (Dropbox import)` };
}
