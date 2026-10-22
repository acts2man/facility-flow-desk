import React, { useState } from "react";
import { Loader2, CheckCircle2, AlertTriangle, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import ProofPicker from "@/components/insurancecheck/ProofPicker";
import ProofViewer from "@/components/insurancecheck/ProofViewer";
import {
  buildProofPath, explainCheckError, saveBlocker, LAPSED_MESSAGE,
  OUTCOME_LABELS, STATUS_LABELS, RECUPERATIVE_ONLY_SOURCE,
} from "@/lib/weeklyInsuranceCheck";
import { uploadProof, recordCheck } from "@/lib/weeklyInsuranceCheckApi";

const OUTCOMES = [
  { value: "active", label: "Active" },
  { value: "unable_to_verify", label: "Unable to verify" },
  { value: "lapsed", label: "Lapsed" },
];

const STATUS_STYLE = {
  done: "bg-green-100 text-green-800 border-green-200",
  unable_to_verify: "bg-amber-100 text-amber-900 border-amber-200",
  reopened: "bg-red-100 text-red-800 border-red-200",
  not_checked: "bg-slate-100 text-slate-700 border-slate-200",
};

export function formatPacific(ts) {
  if (!ts) return "";
  const normalized = /Z$|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`;
  return new Date(normalized).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

/**
 * One resident on the weekly list. `check` is this week's latest recorded check
 * for the resident (or null). Done rows show who/when/outcome and the
 * screenshot; every other row shows the form. Nothing is recorded until Save,
 * and Save uploads the screenshot first, then calls the database function.
 */
export default function CheckRow({ row, check, names, onSaved }) {
  const [outcome, setOutcome] = useState("active");
  const [file, setFile] = useState(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const done = row.week_status === "done";
  const blocker = saveBlocker({ outcome, hasScreenshot: !!file, note });

  const save = async () => {
    if (blocker || saving) return;
    setSaving(true);
    setError(null);
    try {
      const path = buildProofPath({
        weekStart: row.week_start, residentId: row.resident_id, uuid: crypto.randomUUID(), mimeType: file.type,
      });
      if (!path) throw new Error("Only PNG, JPEG or WebP images can be attached.");
      await uploadProof(path, file);
      await recordCheck({ residentId: row.resident_id, outcome, screenshotPath: path, note: note.trim() });
      setFile(null);
      setNote("");
      setOutcome("active");
      onSaved?.();
    } catch (e) {
      setError(explainCheckError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`rounded-lg border p-3 sm:p-4 ${done ? "bg-muted/30" : "bg-background"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-medium">{row.resident_name}</div>
          <div className="text-sm text-muted-foreground">{row.home_name || "No home on file"}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {row.no_anthem_policy && (
              <Badge variant="outline" className="border-red-300 bg-red-50 text-red-700">No Anthem policy on file</Badge>
            )}
            {row.scope_source === RECUPERATIVE_ONLY_SOURCE && (
              <Badge variant="outline" className="border-sky-300 bg-sky-50 text-sky-800">Recuperative only</Badge>
            )}
          </div>
        </div>
        <Badge variant="outline" className={STATUS_STYLE[row.week_status] || STATUS_STYLE.not_checked}>
          {STATUS_LABELS[row.week_status] || row.week_status}
        </Badge>
      </div>

      {check && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="flex items-center gap-1">
            {check.outcome === "active" ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <AlertTriangle className="w-4 h-4 text-amber-600" />}
            {OUTCOME_LABELS[check.outcome] || check.outcome}
          </span>
          <span className="text-muted-foreground">
            Checked by {names?.[check.checked_by] || "a staff member"} on {formatPacific(check.checked_at)}
          </span>
          {check.screenshot_path && <ProofViewer path={check.screenshot_path} title={`${row.resident_name}: screenshot`} />}
          {check.note && <span className="w-full text-muted-foreground">Note: {check.note}</span>}
          {check.review_status === "wrong" && (
            <span className="w-full text-red-700">Spot check marked this wrong{check.review_note ? `: ${check.review_note}` : ""}. Check again.</span>
          )}
        </div>
      )}

      {!done && (
        <div className="mt-3 space-y-3">
          <ProofPicker file={file} onChange={(f) => { setFile(f); setError(null); }} onError={setError} disabled={saving} />
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Outcome">
            {OUTCOMES.map((o) => (
              <Button
                key={o.value}
                type="button"
                size="sm"
                role="radio"
                aria-checked={outcome === o.value}
                variant={outcome === o.value ? "default" : "outline"}
                onClick={() => { setOutcome(o.value); setError(null); }}
                disabled={saving}
              >
                {o.label}
              </Button>
            ))}
          </div>
          {outcome === "unable_to_verify" && (
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why couldn't you verify? (required)"
              className="min-h-[60px]"
              disabled={saving}
            />
          )}
          {outcome === "lapsed" ? (
            <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <Info className="mt-0.5 w-4 h-4 shrink-0" /> {LAPSED_MESSAGE}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" onClick={save} disabled={!!blocker || saving}>
                {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
                {outcome === "active" ? "Verified active as of today" : "Save: unable to verify"}
              </Button>
              {blocker && !saving && <span className="text-xs text-muted-foreground">{blocker}</span>}
            </div>
          )}
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
