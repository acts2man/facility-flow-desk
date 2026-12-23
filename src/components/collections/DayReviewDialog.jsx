import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/lib/supabaseClient";
import { money, plural, OUTCOME_LABELS, METHOD_LABELS } from "@/lib/collectorReport";

export async function fetchCollectorDay(day) {
  const { data, error } = await supabase.rpc("get_collector_day", { p_date: day || null });
  if (error) throw error;
  return data;
}

function Stat({ label, value }) {
  return (
    <div className="rounded-md border p-2 text-center">
      <p className="text-lg font-semibold">{value}</p>
      <p className="text-[11px] text-muted-foreground">{label}</p>
    </div>
  );
}

/**
 * The collector's own end-of-day review. Shows what she did today, what was due
 * and what is carried to tomorrow, and lets her add a note that goes into the
 * owners' weekly report alongside her numbers. No grades.
 */
export default function DayReviewDialog({ open, onOpenChange, day, cleared }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["collector-day", day],
    queryFn: () => fetchCollectorDay(day),
    enabled: open,
  });
  const d = q.data;
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (open) { setError(null); setSaved(false); }
  }, [open]);
  useEffect(() => {
    if (d) setNote(d.review?.note || "");
  }, [d]);

  async function save() {
    setSaving(true); setError(null);
    const { error: err } = await supabase.rpc("collections_daily_review_save", {
      p_date: d?.date || day || null,
      p_note: note.trim() || null,
    });
    setSaving(false);
    if (err) { setError(err.message || String(err)); return; }
    setSaved(true);
    qc.invalidateQueries({ queryKey: ["collector-day"] });
    qc.invalidateQueries({ queryKey: ["collector-report"] });
  }

  const a = d?.attempts || {};
  const w = d?.work || {};
  const qd = d?.queue || {};

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{cleared ? "Nice work, your list is clear" : "Your day"}</DialogTitle>
          <DialogDescription>
            Here is what you did today. These efforts go into the owners' weekly report, so add
            anything they should know, or correct a note, before you go.
          </DialogDescription>
        </DialogHeader>

        {q.isLoading && <p className="text-sm text-muted-foreground">Loading your day…</p>}
        {q.error && (
          <p className="text-sm text-red-700">Could not load your day: {q.error.message}</p>
        )}

        {d && (
          <div className="space-y-4 text-sm">
            <section>
              <h3 className="font-medium mb-2">What you did</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Stat label="Collection attempts" value={a.total || 0} />
                <Stat label="Accounts reached out to" value={a.accounts || 0} />
                <Stat label="Payments posted" value={w.payments_posted || 0} />
                <Stat label="Tasks done" value={w.tasks_closed || 0} />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {plural(a.calls, "call")}, {plural(a.emails, "email")}, {plural(a.texts, "text")}
                {a.mail ? `, ${plural(a.mail, "letter")}` : ""}
                {" · "}{a.reached || 0} reached{" · "}{plural(a.promises, "promise")} to pay
                {w.payments_posted ? ` · ${money(w.payments_posted_amount)} posted` : ""}
                {w.invoice_adjustments ? ` · ${plural(w.invoice_adjustments, "invoice adjustment")}` : ""}
              </p>
              {w.mastercare_payments_posted > 0 && (
                <p className="text-xs text-muted-foreground">
                  Also {plural(w.mastercare_payments_posted, "MasterCare payment")} posted
                  ({money(w.mastercare_payments_amount)}); MasterCare is tracked separately.
                </p>
              )}
              {a.resends > 0 && (
                <p className="text-xs text-muted-foreground">
                  {plural(a.resends, "invoice resend")} recorded. Resends are kept for the record but
                  are not counted as attempts.
                </p>
              )}
            </section>

            <section>
              <h3 className="font-medium mb-1">Today's list</h3>
              <p className="text-xs text-muted-foreground">
                {qd.due || 0} accounts were due: {qd.worked || 0} worked, {qd.skipped || 0} closed with
                a reason{qd.closed_no_attempt ? `, ${qd.closed_no_attempt} closed without an attempt` : ""}
                {`, ${qd.open || 0} still open`}.
                {d.tasks_open_due ? ` ${plural(d.tasks_open_due, "task")} due or past due.` : ""}
              </p>
              {(d.carried || []).length > 0 && (
                <div className="mt-2 rounded-md border bg-muted/30 p-2">
                  <p className="text-xs font-medium mb-1">Carried to tomorrow</p>
                  <ul className="text-xs space-y-0.5">
                    {d.carried.map((c) => (
                      <li key={c.id} className="flex justify-between gap-2">
                        <span>{c.resident_name || "Unknown"}{c.payer_name ? ` · ${c.payer_name}` : ""}</span>
                        <span className="text-muted-foreground">{c.amount != null ? money(c.amount) : ""}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            {(d.efforts || []).length > 0 && (
              <section>
                <h3 className="font-medium mb-1">Your notes today</h3>
                <ul className="space-y-1 text-xs">
                  {d.efforts.map((e) => (
                    <li key={e.id} className="rounded border p-2">
                      <span className="font-medium">{e.resident_name || "Account"}</span>
                      {" · "}{METHOD_LABELS[e.contact_method] || e.contact_method || ""}
                      {" · "}{OUTCOME_LABELS[e.outcome] || e.outcome || ""}
                      {e.notes ? <p className="text-muted-foreground mt-0.5">{e.notes}</p> : null}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h3 className="font-medium mb-1">Anything to add for the owners?</h3>
              <Textarea
                value={note}
                maxLength={2000}
                onChange={(e) => setNote(e.target.value)}
                placeholder="For example: called CEPS once for all six residents; Smith family asked us to call back Monday; the note on Jones should say $500, not $50."
                rows={3}
              />
              {error && <p className="text-xs text-red-700 mt-1">{error}</p>}
              {saved && <p className="text-xs text-emerald-700 mt-1">Saved. Thank you.</p>}
            </section>
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <Link
            to={d?.date ? `/collector-report?start=${d.date}&end=${d.date}` : "/collector-report"}
            className="text-xs text-primary hover:underline self-center"
          >
            Open the full report
          </Link>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
            <Button onClick={save} disabled={saving || !d}>
              {saving ? "Saving…" : "Save my review"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
