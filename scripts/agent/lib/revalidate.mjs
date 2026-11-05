// Re-check a previously produced investigation report against the commit the implementation will actually run on.
// A report is only a plan for one task at one commit: if main moved, the task changed, the file was edited, or it is not the host-validated
// "ready" report, it is refused (never repaired). Pure apart from reading the file.
import fs from "node:fs";
import { investigationCoversTask, REPORT_VERSION } from "../../../infra/agent/lib/investigation.mjs";
import { scanText } from "../../../infra/agent/lib/secretScan.mjs";

const MAX_BYTES = 512 * 1024;

/** @returns {{ok:boolean, problems:string[], report?:object}} */
export function revalidateReport({ reportFile, task, head }) {
  const problems = [];
  let raw;
  try { const st = fs.statSync(reportFile); if (!st.isFile()) throw new Error("not a file"); if (st.size > MAX_BYTES) return { ok: false, problems: ["investigation report is unreasonably large"] }; raw = fs.readFileSync(reportFile, "utf8"); }
  catch { return { ok: false, problems: ["investigation report file unreadable"] }; }
  let report; try { report = JSON.parse(raw); } catch { return { ok: false, problems: ["investigation report is not valid JSON"] }; }
  if (!report || typeof report !== "object" || Array.isArray(report)) return { ok: false, problems: ["investigation report has the wrong shape"] };
  if (report.schema_version !== REPORT_VERSION) problems.push("investigation report is from another schema version: re-run the investigation");
  if (!/^[0-9a-f]{40}$/.test(head ?? "")) problems.push("current commit is unknown");
  else if (report.source_sha !== head) problems.push(`the investigation was made for commit ${String(report.source_sha).slice(0, 12)} but this checkout is ${head.slice(0, 12)}: re-run the investigation on the current main`);
  if (scanText(raw).length) problems.push("investigation report contains secret-shaped content");
  const c = investigationCoversTask({ report, task, sourceSha: head });
  if (!c.ok) problems.push(...c.why);
  return { ok: problems.length === 0, problems: [...new Set(problems)], report: problems.length ? undefined : report };
}
