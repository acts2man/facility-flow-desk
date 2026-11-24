import React, { useState, useEffect, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { diagnosisIsSuperseded } from "@/lib/aiDeveloperAssessment";
import {
  Sparkles, Loader2, RefreshCw, ChevronRight, ChevronDown,
  Database, MessageSquareReply, Wand2, Quote,
} from "lucide-react";
import { triggerAiTriage } from "./supportApi";
import { formatTimestamp } from "@/lib/dates";

// Confidence → badge styling. high=green, medium=amber, low=gray (per spec).
const CONFIDENCE = {
  high: { label: "High confidence", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  medium: { label: "Medium confidence", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  low: { label: "Low confidence", cls: "bg-gray-100 text-gray-600 border-gray-200" },
};

// Proposed-fix type → visually distinct badge.
const FIX_TYPE = {
  reply_only: { label: "Self-serve reply", cls: "bg-blue-50 text-blue-700 border-blue-200", icon: MessageSquareReply },
  data_change: { label: "Data change proposed", cls: "bg-purple-50 text-purple-700 border-purple-200", icon: Database },
  code_change: { label: "Application change proposed", cls: "bg-amber-50 text-amber-800 border-amber-200", icon: Wand2 },
};

// Engineering classification (added 2026-11-06, unified AI support/developer system). The verdict is re-derived from the
// ticket text on the server (triageClassification.ts), not trusted from the model: so a mismatched classification here
// is a server bug, not reporter steering.
const CLASSIFICATION_STYLES = {
  bug: { label: "Application bug", cls: "bg-rose-50 text-rose-800 border-rose-200" },
  missing_feature: { label: "Missing feature", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  data_problem: { label: "Data problem", cls: "bg-purple-50 text-purple-700 border-purple-200" },
  configuration_problem: { label: "Configuration problem", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  user_question: { label: "User question", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  needs_clarification: { label: "Needs clarification", cls: "bg-gray-100 text-gray-700 border-gray-200" },
};

// A ticket is "very recently created" (triage likely still running, ~15-40s) for
// a few minutes after creation. Used to show the "AI is diagnosing…" placeholder.
const DIAGNOSING_WINDOW_MS = 3 * 60 * 1000;
// While diagnosing, quietly poll for the diagnosis to land.
const POLL_INTERVAL_MS = 10_000;
const POLL_MAX_TRIES = 6;

function createdMsOf(ticket) {
  const raw = ticket?.created_at;
  if (!raw) return 0;
  // timestamptz values already carry their own offset (Z, +hh:mm, or -hh:mm);
  // parse directly. The previous code appended "Z" to any offset-less string,
  // which corrupted Pacific-offset values (…-07:00Z → Invalid Date → 0) and
  // silently suppressed the "AI is diagnosing…" state + auto-poll.
  const ms = new Date(raw).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function Section({ label, children }) {
  if (children == null || children === "") return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-0.5">{label}</p>
      <p className="text-sm text-foreground whitespace-pre-wrap break-words">{children}</p>
    </div>
  );
}

/**
 * AiTriagePanel — admin-only review of the ai-triage-ticket diagnosis.
 *
 * Rendered above the thread in TicketDetail, and ONLY for admins (the caller
 * gates on useSupportAdmin). Internally it branches on whether ticket.ai_diagnosis
 * exists:
 *   - present  → full review (confidence + fix-type badges, root cause, proposed
 *                fix, evidence, collapsible queries, drafted reply + "Use this
 *                reply", "Re-run triage").
 *   - absent   → a subtle "AI is diagnosing…" placeholder when the ticket was
 *                just created (triage still running), plus a "Run AI triage"
 *                manual fallback.
 *
 * onRefetch  — refetches the ticket + thread (TicketDetail's refresh).
 * onUseReply — populates the admin reply composer with the drafted reply text.
 */
export default function AiTriagePanel({ assessment, ticket, onRefetch, onUseReply }) {
  const dx = ticket?.ai_diagnosis || null;
  const [running, setRunning] = useState(false);
  const [showQueries, setShowQueries] = useState(false);

  const createdMs = createdMsOf(ticket);
  const isRecent = createdMs > 0 && Date.now() - createdMs < DIAGNOSING_WINDOW_MS;
  const diagnosing = !dx && ticket?.ai_handled !== true && isRecent;

  // While a fresh ticket is being diagnosed, quietly poll for the diagnosis to
  // appear (bounded). Once dx lands (prop updates) the effect re-runs and exits.
  useEffect(() => {
    if (!diagnosing || running) return undefined;
    let tries = 0;
    const id = setInterval(() => {
      tries += 1;
      onRefetch?.();
      if (tries >= POLL_MAX_TRIES) clearInterval(id);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [diagnosing, running, onRefetch]);

  const runTriage = useCallback(async () => {
    setRunning(true);
    try {
      // triggerAiTriage is best-effort (never throws) and resolves when the
      // function finishes (~15-40s). A short settle, then refetch to pull the
      // freshly written ai_diagnosis.
      await triggerAiTriage(ticket.id);
      await new Promise((r) => setTimeout(r, 1500));
      await onRefetch?.();
    } finally {
      setRunning(false);
    }
  }, [ticket?.id, onRefetch]);

  // Declared before the early return below: the "no diagnosis yet" branch reads it too, and a ticket that was just saved
  // always lands there. Reading a const above its declaration throws "Cannot access ... before initialization".
  // Once the AI Developer has assessed the ticket, this panel is history: it was produced from the wording alone, without
  // reading the code. It is kept (never deleted) so the trail stays, but it must not read as the engineering verdict.
  const superseded = diagnosisIsSuperseded(assessment);

  // ── No diagnosis yet ──────────────────────────────────────────────────────
  if (!dx) {
    return (
      <Card className={superseded ? "mb-4 border-slate-200 bg-slate-50/60" : "mb-4 border-indigo-200 bg-indigo-50/30"}>
        <CardContent className="py-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              AI Triage
            </div>
            <Button
              size="sm"
              variant="outline"
              className="border-indigo-300 text-indigo-800 hover:bg-indigo-100"
              onClick={runTriage}
              disabled={running}
            >
              {running
                ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Running…</>
                : <><Wand2 className="w-3.5 h-3.5 mr-1.5" />Run AI triage</>}
            </Button>
          </div>
          <p className="text-sm text-indigo-800/80 mt-2 flex items-center gap-2">
            {(diagnosing || running) ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                AI is diagnosing this ticket… this usually takes under a minute.
              </>
            ) : (
              "No AI diagnosis yet. Run triage to investigate this ticket automatically."
            )}
          </p>
        </CardContent>
      </Card>
    );
  }

  // ── Diagnosis present ─────────────────────────────────────────────────────
  const conf = CONFIDENCE[dx.confidence] || { label: dx.confidence || "Unknown", cls: "bg-gray-100 text-gray-600 border-gray-200" };
  const fix = FIX_TYPE[dx.proposed_fix_type] || null;
  const FixIcon = fix?.icon;
  const queries = Array.isArray(dx.queries_run) ? dx.queries_run : [];
  const eng = dx.engineering && typeof dx.engineering === "object" ? dx.engineering : null;
  const classStyle = eng?.classification ? CLASSIFICATION_STYLES[eng.classification] : null;
  const clarifying = Array.isArray(eng?.clarifying_questions) ? eng.clarifying_questions.filter(Boolean) : [];
  const indep = eng?.independent_check && typeof eng.independent_check === "object" ? eng.independent_check : null;
  const draftedReply = dx.drafted_reply || "";

  return (
    <Card className={superseded ? "mb-4 border-slate-200 bg-slate-50/60" : "mb-4 border-indigo-200 bg-indigo-50/30"}>
      <CardContent className="py-4 space-y-3">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              AI Triage
            </span>
            {superseded && (
              <Badge variant="outline" className="text-xs bg-slate-100 text-slate-700 border-slate-300">History - superseded by the assessment</Badge>
            )}
            <Badge variant="outline" className={`text-xs ${conf.cls}`}>{conf.label}</Badge>
            {classStyle && (
              <Badge variant="outline" className={`text-xs ${classStyle.cls}`}>{classStyle.label}</Badge>
            )}
            {eng?.module_label && (
              <Badge variant="outline" className="text-xs bg-white text-indigo-900 border-indigo-200">{eng.module_label}</Badge>
            )}
            {eng?.protected_review && (
              <Badge variant="outline" className="text-xs bg-rose-100 text-rose-900 border-rose-300">Protected review</Badge>
            )}
            {fix && (
              <Badge variant="outline" className={`text-xs ${fix.cls}`}>
                {FixIcon && <FixIcon className="w-3 h-3 mr-1" />}{fix.label}
              </Badge>
            )}
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-indigo-700 hover:text-indigo-900 hover:bg-indigo-100"
            onClick={runTriage}
            disabled={running}
          >
            {running
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Re-running…</>
              : <><RefreshCw className="w-3.5 h-3.5 mr-1.5" />Re-run triage</>}
          </Button>
        </div>

        {clarifying.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
            <p className="text-xs font-semibold text-amber-900 uppercase tracking-wide mb-1">Questions for the reporter</p>
            <ul className="text-sm text-amber-900 list-disc pl-5 space-y-0.5">
              {clarifying.map((q, i) => <li key={i}>{q}</li>)}
            </ul>
          </div>
        )}
        {superseded && (
          <p className="text-xs text-slate-600">
            This triage was produced from the ticket's wording alone, before any code was read. The AI Developer assessment below is the engineering evidence; this is kept as history.
          </p>
        )}
        <Section label="Root cause">{dx.root_cause}</Section>
        <Section label="Proposed fix">{dx.proposed_fix_description}</Section>
        {eng?.engineering_summary && <Section label="For engineering">{eng.engineering_summary}</Section>}
        <Section label="Evidence">{dx.evidence}</Section>
        {indep && typeof indep.agrees_with_prior_diagnosis === "boolean" && (
          <div className={`rounded-md border p-2 text-xs ${indep.agrees_with_prior_diagnosis ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900"}`}>
            <span className="font-semibold">Independent check: </span>
            {indep.agrees_with_prior_diagnosis ? "agrees with the earlier diagnosis" : "disagrees with the earlier diagnosis"}
            {indep.notes ? <span className="block mt-0.5 whitespace-pre-wrap">{indep.notes}</span> : null}
          </div>
        )}

        {/* Collapsible queries */}
        {queries.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setShowQueries((v) => !v)}
              className="flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-900"
            >
              {showQueries ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Queries run ({queries.length})
            </button>
            {showQueries && (
              <pre className="mt-1.5 max-h-64 overflow-auto rounded-md bg-slate-900 text-slate-100 text-[11px] leading-relaxed p-3 whitespace-pre-wrap break-words">
                {queries.map((q, i) => `${i + 1}. ${q}`).join("\n\n")}
              </pre>
            )}
          </div>
        )}

        {/* Drafted reply */}
        {draftedReply && (
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                <Quote className="w-3.5 h-3.5" />Drafted reply
              </p>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs border-indigo-300 text-indigo-800 hover:bg-indigo-100"
                onClick={() => onUseReply?.(draftedReply)}
              >
                <MessageSquareReply className="w-3.5 h-3.5 mr-1.5" />Use this reply
              </Button>
            </div>
            <blockquote className="border-l-2 border-indigo-300 bg-white/70 rounded-r-md px-3 py-2 text-sm text-foreground whitespace-pre-wrap break-words">
              {draftedReply}
            </blockquote>
            <p className="text-[11px] text-muted-foreground mt-1">
              Loads into the reply box below so you can edit before sending — nothing is sent automatically.
            </p>
          </div>
        )}

        {/* Provenance */}
        <p className="text-[11px] text-muted-foreground pt-1 border-t border-indigo-100">
          Generated by AI{dx.model ? ` · ${dx.model}` : ""}
          {dx.generated_at ? ` · ${formatTimestamp(dx.generated_at)}` : ""} — review before acting.
        </p>
      </CardContent>
    </Card>
  );
}
