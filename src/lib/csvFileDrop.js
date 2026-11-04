// Drag-and-drop helpers for the CSV upload drop zone (/bank-import step 2).
// Pure functions so they can be tested without a DOM. UI only: nothing here
// parses, imports or writes anything. A file that passes is handed to the same
// callback the file picker uses.

// True when the drag carries files (not selected text, a link, etc.).
export function dragHasFiles(dataTransfer) {
  const types = dataTransfer?.types;
  if (!types) return false;
  // DOMStringList in some browsers, array in others.
  return Array.from(types).includes("Files");
}

// Extension check, not MIME: Windows often reports a CSV as
// "application/vnd.ms-excel" and some browsers report "" for it.
export function isCsvFileName(name) {
  return typeof name === "string" && /\.csv$/i.test(name.trim());
}

// Decide what to do with a drop. Returns { file } for exactly one .csv file,
// or { error } with a message to show the user.
export function pickDroppedCsv(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) {
    return { error: "Nothing was dropped. Drag a .csv file from your computer onto the box." };
  }
  if (files.length > 1) {
    return { error: `You dropped ${files.length} files. Drop one .csv file at a time.` };
  }
  const f = files[0];
  if (!isCsvFileName(f?.name)) {
    return { error: `"${f?.name || "That file"}" is not a .csv file. Only .csv files can be imported here.` };
  }
  return { file: f };
}
