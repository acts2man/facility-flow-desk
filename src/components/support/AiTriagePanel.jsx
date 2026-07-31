import React, { useState, useEffect, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
export default function AiTriagePanel({ ticket, onRefetch, onUseReply }) {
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

  // ── No diagnosis yet ──────────────────────────────────────────────────────
  if (!dx) {
    return (
      <Card className="mb-4 border-indigo-200 bg-indigo-50/30">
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
  const draftedReply = dx.drafted_reply || "";

  return (
    <Card className="mb-4 border-indigo-200 bg-indigo-50/30">
      <CardContent className="py-4 space-y-3">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              AI Triage
            </span>
            <Badge variant="outline" className={`text-xs ${conf.cls}`}>{conf.label}</Badge>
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

        <Section label="Root cause">{dx.root_cause}</Section>
        <Section label="Proposed fix">{dx.proposed_fix_description}</Section>
        <Section label="Evidence">{dx.evidence}</Section>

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
