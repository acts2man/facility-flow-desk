// The agent's output directory is untrusted. Only these files, as plain regular files under a size cap, are accepted.
import fs from "node:fs";
import path from "node:path";
import { OUTPUT_FILES } from "../../../infra/agent/agent-loop.mjs";

export const MAX_BYTES = { "changes.patch": 5 * 1024 * 1024, default: 1024 * 1024 };

/** @returns {{ok:boolean, problems:string[]}} */
export function checkOutDir(dir) {
  const problems = [];
  let names;
  try { names = fs.readdirSync(dir); } catch { return { ok: false, problems: ["output directory unreadable"] }; }
  for (const n of names) {
    if (!OUTPUT_FILES.includes(n)) { problems.push(`unexpected entry ${JSON.stringify(n)}`); continue; }
    const st = fs.lstatSync(path.join(dir, n));
    if (!st.isFile()) problems.push(`${n} is not a regular file`);
    else if (st.size > (MAX_BYTES[n] ?? MAX_BYTES.default)) problems.push(`${n} is too large`);
  }
  for (const need of ["result.json", "changes.patch"]) if (!names.includes(need)) problems.push(`missing ${need}`);
  return { ok: problems.length === 0, problems };
}
