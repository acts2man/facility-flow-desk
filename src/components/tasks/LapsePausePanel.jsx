import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { PauseCircle, ExternalLink } from "lucide-react";
import { lapsePauseWarning } from "@/lib/lapsePauseWarning";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const LAPSE_PAUSE_TASK_TYPE = "coverage_lapse_pause_billing";
export const isLapsePauseTask = (task) => task?.task_type === LAPSE_PAUSE_TASK_TYPE;

/**
 * "Pause billing now" on the day-30 coverage-lapse task (owner decision
 * 2026-10-28: billing is never paused automatically; accounting pauses it with
 * one click). Everything runs through coverage_lapse_pause_billing(): a dry run
 * first that names how many MasterCare profiles it would pause, then the real
 * call. The database checks the role (accounting_manager / executive_director /
 * app_manager) and closes this task itself.
 *
 * Before the real call a confirm dialog says billing stops as of today (owner
 * request 2026-12-26): days from today on are not billed, and a final bill at
 * discharge or transfer stops the day before (migration 20261227054100).
 */
export default function LapsePausePanel({ task }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const lapseId = task?.source_entity_id || null;
  const residentId = task?.resident_id || null;
  const open = ["pending", "submitted", "rework"].includes(task?.status);

  const { data: canPause = false } = useQuery({
    queryKey: ["can-pause-lapse-billing"],
    staleTime: 60000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("can_pause_lapse_billing");
      return error ? false : !!data;
    },
  });

  const run = async (dryRun) => {
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("coverage_lapse_pause_billing", { p_lapse_id: lapseId, p_dry_run: dryRun });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || "Billing was not paused.");
      const count = (data.profiles || []).length;
      if (dryRun) {
        setPreview(count);
      } else {
        setPreview(null);
        qc.invalidateQueries({ queryKey: ["tasks"] });
        qc.invalidateQueries({ queryKey: ["coverage-lapse"] });
        qc.invalidateQueries({ queryKey: ["billing-profiles"] });
        toast({ title: "Billing paused", description: `MasterCare billing paused on ${count} profile(s). This task is closed.` });
      }
    } catch (err) {
      toast({ title: "Could not pause billing", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
      <p>30 days have passed since the lapse notice. Check the resident's Insurance tab first: if coverage is back, mark it re-established there and this task closes on its own.</p>
      {residentId && (
        <Link to={`/residents/${residentId}?tab=insurance`} className="inline-flex items-center gap-1 text-xs underline">
          Open Insurance tab <ExternalLink className="w-3 h-3" />
        </Link>
      )}
      {open && canPause && lapseId && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(true)}>
          <PauseCircle className="w-4 h-4 mr-1.5" />Pause billing now
        </Button>
      )}
      {preview === 0 && (
        <p className="font-medium">No MasterCare profile is still billing, so nothing would change.</p>
      )}
      <AlertDialog open={typeof preview === "number" && preview > 0} onOpenChange={(o) => { if (!o && !busy) setPreview(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{lapsePauseWarning(preview || 0).title}</AlertDialogTitle>
            <AlertDialogDescription>{lapsePauseWarning(preview || 0).body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); run(false); }}>
              {busy ? "Pausing..." : "Yes, pause billing"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {open && !canPause && <p className="text-xs">Only accounting or an executive can pause billing.</p>}
    </div>
  );
}
