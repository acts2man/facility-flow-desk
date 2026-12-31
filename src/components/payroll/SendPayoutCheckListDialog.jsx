import React, { useState } from "react";
import { Loader2, Send, Eye, AlertTriangle, CalendarClock } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/components/ui/use-toast";
import { sendPayoutCheckList, firstResult } from "@/lib/payoutCheckList";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Manually generate and send the "checks to cut" list for the pay period on
 * screen — the payroll-gated trigger. It exists so the list can be proved before
 * it is trusted on a real payout, and so someone can fire it by hand at 8am on
 * payout eve when the scheduled send fails.
 *
 * Works for ANY period, including one whose scheduled 7am send is already past
 * (there is no "future only" gate). "Send to me" routes the email to the
 * operator's own inbox for a safe test; "the accountant" routes it to the
 * accounting seat. A preview (dry run) builds the exact list and sends nothing.
 */
export default function SendPayoutCheckListDialog({ open, onOpenChange, period, payDate, holiday }) {
  const { toast } = useToast();
  const [recipient, setRecipient] = useState("self"); // default to the safe target
  const [busy, setBusy] = useState(null);             // 'preview' | 'send' | null
  const [preview, setPreview] = useState(null);
  const [confirmReal, setConfirmReal] = useState(false);

  const periodStart = period?.period_start;
  const periodEnd = period?.period_end;

  async function run(dryRun) {
    setBusy(dryRun ? "preview" : "send");
    try {
      const data = await sendPayoutCheckList({ periodStart, periodEnd, recipient, dryRun });
      const r = firstResult(data);
      if (dryRun) {
        setPreview(r || { status: "no_result" });
        if (r?.status === "no_live_checks") {
          toast({ title: "No live checks", description: "This period has no live-check workers — a real send would send nothing." });
        }
      } else {
        if (r?.status === "sent") {
          toast({
            title: "Checks-to-cut list sent",
            description: `${r.checks} check${r.checks === 1 ? "" : "s"} · ${money(r.total_net)} total → ${recipient === "self" ? "your inbox" : "the accountant"}.`,
          });
          onOpenChange(false);
        } else if (r?.status === "no_live_checks") {
          toast({ title: "Nothing sent", description: "No live checks for this period — no file was sent (by design)." });
        } else {
          toast({ variant: "destructive", title: "Not sent", description: r?.error || r?.status || "Unknown result." });
        }
      }
    } catch (e) {
      toast({ variant: "destructive", title: "Send failed", description: e.message });
    } finally {
      setBusy(null);
      setConfirmReal(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Send the checks-to-cut list</DialogTitle>
          <DialogDescription>
            Pay period {periodStart} – {periodEnd}{payDate ? ` · payout ${payDate}` : ""}. The list comes from
            the payout preview (approved time reports), so the payout runs do not need to be built first. Live
            checks only, grouped by paying LLC.
          </DialogDescription>
        </DialogHeader>

        {holiday && (
          <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <CalendarClock className="h-4 w-4 mt-0.5 shrink-0" />
            <span>
              <b>{payDate}</b> is a US federal banking holiday ({holiday}). Live checks can’t be cashed and ACH
              won’t settle — confirm the payout date with the owner. The date is not changed automatically.
            </span>
          </div>
        )}

        <div className="space-y-2">
          <Label>Send to</Label>
          <RadioGroup value={recipient} onValueChange={setRecipient} className="gap-2">
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="self" id="rcpt-self" />
              Send to me (test — goes to your own inbox)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="accounting" id="rcpt-acct" />
              The accountant (accounting seat)
            </label>
          </RadioGroup>
        </div>

        {preview && (
          <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-1">
            {preview.status === "no_live_checks" ? (
              <p>No live checks for this period{preview.method_unset ? ` · ${preview.method_unset} worker(s) with no method set` : ""}. A real send would send nothing.</p>
            ) : (
              <>
                <p><b>{preview.checks}</b> check{preview.checks === 1 ? "" : "s"} · total {money(preview.total_net)}.</p>
                {preview.not_yet_approved_days > 0 && (
                  <p className="text-amber-700 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> {preview.not_yet_approved_days} worked day(s) still waiting on an approved time report, not in these amounts yet.</p>
                )}
                {preview.method_unset > 0 && (
                  <p className="text-red-700 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> {preview.method_unset} worker(s) owed with NO payment method — listed separately, not as checks.</p>
                )}
                {preview.csv_preview && (
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-background p-2 text-[11px] leading-snug">{preview.csv_preview}</pre>
                )}
              </>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => run(true)} disabled={!!busy}>
            {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
            Preview
          </Button>
          {recipient === "accounting" && !confirmReal ? (
            <Button variant="destructive" onClick={() => setConfirmReal(true)} disabled={!!busy}>
              <Send className="h-4 w-4" /> Send to the accountant…
            </Button>
          ) : (
            <Button onClick={() => run(false)} disabled={!!busy}>
              {busy === "send" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {recipient === "self" ? "Send to me" : "Confirm — send to the accountant"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
