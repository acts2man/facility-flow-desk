// Output transport out of the sandbox. There is no output bind mount: the container prints ONE framed line on stdout at the end and
// the host decodes it itself. Only allowlisted names are accepted, with size caps, and the host (not the container) writes the files.
// The decoder never touches the file system and never trusts a name it was not told to expect.

export const MARK = "AGENTOUT:";
const NAME_RE = /^[a-z0-9][a-z0-9.-]{0,40}$/;

export function frame(files) {
  const obj = {};
  for (const [name, buf] of Object.entries(files)) obj[name] = Buffer.from(buf).toString("base64");
  return MARK + Buffer.from(JSON.stringify({ v: 1, files: obj })).toString("base64");
}

/** @returns {{ ok:boolean, files:Record<string,Buffer>, problems:string[] }} */
export function unframe(stdout, { allowed, maxBytes = { "changes.patch": 5 * 1024 * 1024, default: 1024 * 1024 }, required = [] }) {
  const problems = [];
  const line = String(Buffer.isBuffer(stdout) ? stdout.toString("utf8") : stdout).split("\n").reverse().find((l) => l.startsWith(MARK));
  if (!line) return { ok: false, files: {}, problems: ["no output frame from the container"] };
  let doc;
  try { doc = JSON.parse(Buffer.from(line.slice(MARK.length).trim(), "base64").toString("utf8")); } catch { return { ok: false, files: {}, problems: ["output frame is not valid"] }; }
  if (!doc || doc.v !== 1 || typeof doc.files !== "object" || doc.files === null || Array.isArray(doc.files)) return { ok: false, files: {}, problems: ["output frame has the wrong shape"] };
  const files = {};
  for (const [name, b64] of Object.entries(doc.files)) {
    if (!NAME_RE.test(name) || !allowed.includes(name)) { problems.push(`unexpected output ${JSON.stringify(String(name).slice(0, 40))}`); continue; }
    if (typeof b64 !== "string") { problems.push(`${name} is not a string`); continue; }
    const buf = Buffer.from(b64, "base64");
    if (buf.length > (maxBytes[name] ?? maxBytes.default)) { problems.push(`${name} is too large`); continue; }
    files[name] = buf;
  }
  for (const r of required) if (!files[r]) problems.push(`missing ${r}`);
  return { ok: problems.length === 0, files, problems };
}
