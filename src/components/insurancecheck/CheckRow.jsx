import React, { useState } from "react";
import { Loader2, CheckCircle2, AlertTriangle, Info, ExternalLink } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import ProofPicker from "@/components/insurancecheck/ProofPicker";
import ProofViewer from "@/components/insurancecheck/ProofViewer";
import {
  buildProofPath, explainCheckError, saveBlocker, LAPSED_NOTE,
  OUTCOME_LABELS, STATUS_LABELS, RECUPERATIVE_ONLY_SOURCE,
  REQUIRED_BOXES, PCP_ANSWERS, PCP_ANSWER_LABELS, residentTabHref,
  formatDob, crmCoverageText, crmPcpText, pcpAnswerHint, pcpFollowupNotNeededText,
} from "@/lib/weeklyInsuranceCheck";
import { uploadProof, recordCheck, recordLapsedCheck } from "@/lib/weeklyInsuranceCheckApi";
import { todayLA } from "@/lib/dateLA";
import { useAuth } from "@/lib/AuthContext";
import { Input } from "@/components/ui/input";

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

const NO_BOXES = Object.fromEntries(REQUIRED_BOXES.map((b) => [b.key, false]));

export function formatPacific(ts) {
  if (!ts) return "";
  const normalized = /Z$|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`;
  return new Date(normalized).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

// Opens the resident on one tab in a NEW browser tab, so the weekly list stays put.
function ResidentTabLink({ residentId, tab, children, className, testId }) {
  const href = residentTabHref(residentId, tab);
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className} data-testid={testId}>
      {children}
    </a>
  );
}

/**
 * One resident on the weekly list. `check` is this week's latest recorded check
 * for the resident (or null). Done rows show who/when/outcome and the
 * screenshot; every other row shows the form. Nothing is recorded until Save,
 * and Save uploads the screenshot first, then calls the database function.
 * "Verified active" stays disabled until every required box is ticked and a
 * PCP answer is chosen (the database refuses it otherwise too).
 */
export default function CheckRow({ row, check, names, lapseDates, onSaved }) {
  const lapseDate = check?.lapse_event_id ? lapseDates?.[check.lapse_event_id] : null;
  const [outcome, setOutcome] = useState("active");
  const [file, setFile] = useState(null);
  const [note, setNote] = useState("");
  const [boxes, setBoxes] = useState(NO_BOXES);
  const [pcpAnswer, setPcpAnswer] = useState(null);
  const [pcpNote, setPcpNote] = useState("");
  const [lapseStartDate, setLapseStartDate] = useState(() => todayLA());
  const [noticeDate, setNoticeDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const { user } = useAuth();

  const done = row.week_status === "done";
  const blocker = saveBlocker({ outcome, hasScreenshot: !!file, note, boxes, pcpAnswer, pcpNote, lapseStartDate });
  const pcpChoice = PCP_ANSWERS.find((a) => a.value === pcpAnswer);

  const reset = () => {
    setFile(null);
    setNote("");
    setOutcome("active");
    setBoxes(NO_BOXES);
    setPcpAnswer(null);
    setPcpNote("");
    setLapseStartDate(todayLA());
    setNoticeDate("");
  };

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
      if (outcome === "lapsed") {
        await recordLapsedCheck({
          residentId: row.resident_id, screenshotPath: path, note: note.trim(), lapseStartDate, noticeDate: noticeDate || null, userEmail: user?.email,
        });
      } else {
        await recordCheck({
          residentId: row.resident_id, outcome, screenshotPath: path, note: note.trim(), boxes, pcpAnswer, pcpNote,
        });
      }
      reset();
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
          <ResidentTabLink
            residentId={row.resident_id}
            tab="insurance"
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            testId="wic-resident-link"
          >
            {row.resident_name}
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </ResidentTabLink>
          <div className="text-sm text-muted-foreground">{row.home_name || "No home on file"}</div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm" data-testid="wic-identifiers">
            <span><span className="text-muted-foreground">DOB:</span> {formatDob(row.date_of_birth)}</span>
            <span>
              <span className="text-muted-foreground">Medi-Cal #:</span>{" "}
              {row.medi_cal_cin ? <span className="font-mono">{row.medi_cal_cin}</span> : <span className="text-amber-700">Not on file</span>}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {row.no_anthem_policy && (
              <Badge variant="outline" className="border-red-300 bg-red-50 text-red-700">No Anthem policy on file</Badge>
            )}
            {row.scope_source === RECUPERATIVE_ONLY_SOURCE && (
              <Badge variant="outline" className="border-sky-300 bg-sky-50 text-sky-800">Recuperative only</Badge>
            )}
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Badge variant="outline" className={STATUS_STYLE[row.week_status] || STATUS_STYLE.not_checked}>
            {STATUS_LABELS[row.week_status] || row.week_status}
          </Badge>
          <ResidentTabLink
            residentId={row.resident_id}
            tab="pcp"
            className={buttonVariants({ variant: "outline", size: "sm" })}
            testId="wic-pcp-link"
          >
            PCP tab <ExternalLink className="w-3 h-3 ml-1" aria-hidden="true" />
          </ResidentTabLink>
        </div>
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
          {check.outcome === "lapsed" && lapseDate && (
            <span data-testid="wic-lapse-start">Lapsed since {formatDob(lapseDate)}</span>
          )}
          {check.screenshot_path && <ProofViewer path={check.screenshot_path} title={`${row.resident_name}: screenshot`} />}
          {check.pcp_answer && (
            <span className="w-full text-muted-foreground">
              PCP: {PCP_ANSWER_LABELS[check.pcp_answer] || check.pcp_answer}{check.pcp_note ? ` — ${check.pcp_note}` : ""}
            </span>
          )}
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

          {outcome === "active" && (
            <div className="space-y-3 rounded-md border p-3" data-testid="wic-checklist">
              <div className="text-sm font-medium">Required before saving</div>
              <div className="space-y-2">
                {REQUIRED_BOXES.map((b) => (
                  <label key={b.key} className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={boxes[b.key]}
                      onCheckedChange={(v) => setBoxes((prev) => ({ ...prev, [b.key]: v === true }))}
                      disabled={saving}
                      className="mt-0.5"
                      data-testid={`wic-box-${b.key}`}
                    />
                    <span>
                      {b.label}
                      {b.key === "box_coverage_dates_match" && (
                        <span className="block text-xs text-muted-foreground">CRM: {crmCoverageText(row)}</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
              <div className="space-y-2">
                <div className="text-sm">
                  PCP <span className="text-xs text-muted-foreground">(CRM: {crmPcpText(row)})</span>
                </div>
                {pcpFollowupNotNeededText(row) && (
                  <p className="text-xs text-sky-800" data-testid="wic-pcp-no-followup">{pcpFollowupNotNeededText(row)}</p>
                )}
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="PCP">
                  {PCP_ANSWERS.map((a) => (
                    <Button
                      key={a.value}
                      type="button"
                      size="sm"
                      role="radio"
                      aria-checked={pcpAnswer === a.value}
                      variant={pcpAnswer === a.value ? "default" : "outline"}
                      onClick={() => { setPcpAnswer(a.value); setError(null); }}
                      disabled={saving}
                    >
                      {a.label}
                    </Button>
                  ))}
                </div>
                {pcpAnswerHint(pcpChoice, row) && <p className="text-xs text-muted-foreground">{pcpAnswerHint(pcpChoice, row)}</p>}
                {pcpChoice?.needsNote && (
                  <Textarea
                    value={pcpNote}
                    onChange={(e) => setPcpNote(e.target.value)}
                    placeholder="Short note about the PCP (required)"
                    className="min-h-[50px]"
                    disabled={saving}
                  />
                )}
              </div>
            </div>
          )}

          {outcome === "unable_to_verify" && (
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why couldn't you verify? (required)"
              className="min-h-[60px]"
              disabled={saving}
            />
          )}
          {outcome === "lapsed" && (
            <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <label className="flex flex-wrap items-center gap-2">
                <span>Coverage lapsed on</span>
                <Input
                  type="date"
                  value={lapseStartDate}
                  onChange={(e) => setLapseStartDate(e.target.value)}
                  className="w-auto bg-background"
                  disabled={saving}
                  data-testid="wic-lapse-date"
                />
              </label>
              <label className="flex flex-wrap items-center gap-2">
                <span>Notice received (optional)</span>
                <Input
                  type="date"
                  value={noticeDate}
                  onChange={(e) => setNoticeDate(e.target.value)}
                  className="w-auto bg-background"
                  disabled={saving}
                  data-testid="wic-notice-date"
                />
              </label>
              <p className="flex items-start gap-2">
                <Info className="mt-0.5 w-4 h-4 shrink-0" /> {LAPSED_NOTE}
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={save} disabled={!!blocker || saving} data-testid="wic-save">
              {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
              {outcome === "active" ? "Verified active as of today" : outcome === "lapsed" ? "Save: coverage lapsed" : "Save: unable to verify"}
            </Button>
            {blocker && !saving && <span className="text-xs text-muted-foreground">{blocker}</span>}
          </div>
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
