import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { explainCheckError, residentTabHref } from "@/lib/weeklyInsuranceCheck";
import { fetchOpenPcpFollowups, closeFollowupHomeGap } from "@/lib/weeklyInsuranceCheckApi";

function usDate(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${m}/${d}/${y}`;
}

function FollowupRow({ f, onClosed }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const canClose = f.is_due && !f.has_crm_pcp;

  const close = async () => {
    if (!note.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await closeFollowupHomeGap({ taskId: f.task_id, note: note.trim() });
      setOpen(false);
      setNote("");
      onClosed?.();
    } catch (e) {
      setError(explainCheckError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <a
            href={residentTabHref(f.resident_id, "pcp")}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            {f.resident_name} <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
          <div className="text-muted-foreground">
            {f.home_name || "No home on file"} · Due {usDate(f.due_date)} · {f.assigned_to_name || "Unassigned"}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {f.has_crm_pcp && <Badge variant="outline" className="border-green-300 bg-green-50 text-green-800">PCP now on file: mark the task done</Badge>}
          {f.is_due && !f.has_crm_pcp && <Badge variant="outline" className="border-red-300 bg-red-50 text-red-700">Due</Badge>}
          {f.chase_raised && <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-900">Compliance chasing the home</Badge>}
        </div>
      </div>
      {canClose && !open && (
        <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setOpen(true)}>
          Home did not provide PCP
        </Button>
      )}
      {open && (
        <div className="mt-2 space-y-2">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What did the home say? (required)"
            className="min-h-[50px]"
            disabled={busy}
          />
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={close} disabled={!note.trim() || busy}>
              {busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
              Close as &quot;Home did not provide PCP&quot;
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setError(null); }} disabled={busy}>
              Cancel
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Recorded as the home&apos;s gap, not a Resident Services miss.</p>
        </div>
      )}
      {error && <p className="mt-2 text-red-600" role="alert">{error}</p>}
    </div>
  );
}

/**
 * Open "Get PCP from home" follow-ups raised by the weekly check's
 * "No PCP in CRM / could not verify" answer. Each closes when a PCP is entered
 * (Mark done in Tasks) or, once due with still no PCP, here as
 * "Home did not provide PCP" (close_pcp_followup_home_gap, note required).
 */
export default function PcpFollowupsPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["weekly-insurance-pcp-followups"], queryFn: fetchOpenPcpFollowups });
  const rows = q.data || [];
  if (q.isLoading || (!q.error && rows.length === 0)) return null;

  return (
    <div className="space-y-2 rounded-lg border bg-card p-4">
      <div className="font-medium">PCP follow-ups ({rows.length})</div>
      {q.error && <p className="text-sm text-red-600">{explainCheckError(q.error)}</p>}
      {rows.map((f) => (
        <FollowupRow
          key={f.task_id}
          f={f}
          onClosed={() => qc.invalidateQueries({ queryKey: ["weekly-insurance-pcp-followups"] })}
        />
      ))}
    </div>
  );
}
