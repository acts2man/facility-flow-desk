/**
 * SetUpAutopayButton — "Set Up Autopay", the staff-facing copy-only control
 * that hands back this RESIDENT's enrollment URL (https://sacseniorcarecrm.com/
 * enroll/<token>) so it can be read to a family over the phone or pasted into a
 * message somebody writes themselves.
 *
 * The sibling of GetPayLinkButton, built the same way and for the same reason:
 * mint_autopay_enroll_link had shipped with ZERO call sites, so the only way to
 * get an enrollment link was a hand-written INSERT. This is that missing path.
 *
 * COPY-ONLY. This button emails nobody, texts nobody, charges nothing, and
 * writes nothing to the resident. The page behind the link is what collects a
 * payment method, and even that page takes no money — see EnrollAutopayPage.
 *
 * PER-RESIDENT, NOT PER-INVOICE, which is why it lives in the resident billing
 * tab's action row rather than on an invoice. Autopay authorizes a recurring
 * debit against whatever the resident owes in future months; there is no
 * invoice to attach it to.
 *
 * ELIGIBILITY IS THE SERVER'S ANSWER, NOT A GUESS. Unlike GetPayLinkButton —
 * which can pre-compute an invoice's eligibility from a row it already has —
 * every fact that disqualifies a resident here (no active placement, LLC not on
 * hosted checkout, no billing email) lives behind joins the billing tab has not
 * loaded. So this button stays enabled and asks; the refusal comes back as a
 * reason and is shown in the panel. That is a deliberate trade: one round trip
 * on click, against a tooltip that would need three more queries per resident
 * to render honestly.
 */
import React, { useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { CalendarSync, Copy, Check, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { canSetUpAutopay, fetchAutopayEnrollLink } from "@/lib/autopayEnrollLink";

export default function SetUpAutopayButton({ resident }) {
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);     // { url, reused }
  const [refusal, setRefusal] = useState(null);   // { code, reason }
  const [copied, setCopied] = useState(false);

  const allowed = canSetUpAutopay(actualFunctionalRole, actualUser);
  const residentId = resident?.id;

  const handleOpen = useCallback(async (nextOpen) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCopied(false);
      return;
    }
    // Re-fetch on every open rather than caching the URL in state: the server
    // is the authority on whether this resident is still enrollable, and a
    // resident discharged in another tab since the last click must not hand out
    // a live-looking link.
    setLoading(true);
    setResult(null);
    setRefusal(null);
    try {
      const res = await fetchAutopayEnrollLink(base44, residentId);
      if (!res.ok) {
        // Shown in the panel, not as a toast that vanishes: every refusal here
        // names something a person has to go and FIX (add a billing email,
        // place the resident, enable the LLC), so it needs to stay on screen
        // long enough to act on.
        setRefusal(res);
        return;
      }
      setResult(res);
    } catch (err) {
      setOpen(false);
      console.error("[set up autopay] failed:", err);
      toast({
        title: "Could not get enrollment link",
        description: err?.message || "Unexpected error",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [residentId, toast]);

  const handleCopy = useCallback(async () => {
    if (!result?.url) return;
    try {
      await navigator.clipboard.writeText(result.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({
        title: "Copy failed",
        description: "Select the link and copy it manually.",
        variant: "destructive",
      });
    }
  }, [result?.url, toast]);

  // Role gate: not their tool, so it is not their button. (The RPC re-checks —
  // this only keeps the UI honest.)
  if (!allowed) return null;
  // Nothing to enroll without a resident to enroll.
  if (!residentId) return null;

  return (
    <Popover open={open} onOpenChange={handleOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <CalendarSync className="w-3.5 h-3.5 mr-1.5" />
          Set Up Autopay
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-3">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Autopay Enrollment Link
            </p>
            {result?.reused && (
              <span className="text-[10px] text-muted-foreground">Existing link</span>
            )}
          </div>

          {loading && (
            <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Getting link…
            </div>
          )}

          {!loading && refusal && (
            <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <p className="text-[11px] leading-snug text-amber-900">{refusal.reason}</p>
            </div>
          )}

          {!loading && result && (
            <>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={result.url}
                  onFocus={(e) => e.target.select()}
                  className="h-8 text-xs font-mono"
                />
                <Button size="sm" className="h-8 shrink-0" onClick={handleCopy}>
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 mr-1" />
                      Copied!
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3 mr-1" />
                      Copy
                    </>
                  )}
                </Button>
              </div>

              <p className="text-[11px] leading-snug text-muted-foreground">
                Copy-only — nothing was emailed. The family sets up automatic
                monthly payments on this page. Nothing is charged there.
              </p>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
