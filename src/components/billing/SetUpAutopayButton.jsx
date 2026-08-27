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
 * ── IT ASKS WHICH PAYER FIRST ──────────────────────────────────────────────
 * An enrollment link is bound to a BILLING PROFILE, not just a resident,
 * because "the resident's saved card" is an ambiguous instruction: 23% of
 * residents with an open balance owe two invoices to two different payers at
 * the same moment, and an unbound authorization could put one payer's method
 * behind the other's balance. So opening this panel calls
 * list_autopay_billing_profiles first and mints second.
 *
 * EVERY PAYER TYPE IS OFFERED. MasterCare, CalAIM, Kaiser, ILS, ASC, Alta,
 * Sutter, Private Pay, Charity — the picker lists them all, and staff pick the
 * one they mean by name. Nothing in this component may filter a row out by
 * payer category; what keeps one payer's saved method off another payer's
 * invoice is the binding written on the row, not a shortened list.
 *
 * The three shapes that produces, in order of how often they happen:
 *   1 profile   — auto-selected, no prompt, mint immediately. This is nearly
 *                 every resident, and it is why the picker is not the default
 *                 experience: making staff choose from a list of one is a
 *                 question with no information in it.
 *   0 profiles  — a clear refusal naming what is missing. Not a spinner and not
 *                 a mint that would be refused server-side.
 *   2+ profiles — a picker. It leads with the PAYER ALIAS, so "MasterCare
 *                 Long-Term" and "Private Pay (Resident's Portion)" are chosen
 *                 explicitly, and carries the billing contact's name and type
 *                 underneath, because two profiles can sit on the SAME alias (a
 *                 daughter, and a payee/representative-payee service paying from
 *                 the resident's benefits) and then the alias is identical on
 *                 both rows and the contact is all that separates them.
 *
 * THE REFUSALS ARE THE SERVER'S ANSWER, NOT A GUESS. Unlike GetPayLinkButton —
 * which can pre-compute an invoice's eligibility from a row it already has —
 * every fact that stops a mint here (no active placement, LLC not on hosted
 * checkout, no billing email on the chosen profile) lives behind joins the
 * billing tab has not loaded. So this button stays enabled and asks; the
 * refusal comes back as a reason and is shown in the panel. That is a
 * deliberate trade: one round trip on click, against a tooltip that would need
 * three more queries per resident to render honestly.
 */
import React, { useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { CalendarSync, Copy, Check, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import {
  canSetUpAutopay,
  fetchAutopayEnrollLink,
  fetchAutopayBillingProfiles,
  AUTOPAY_ENROLL_REASONS,
} from "@/lib/autopayEnrollLink";

export default function SetUpAutopayButton({ resident }) {
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);     // { url, reused, payerName }
  const [refusal, setRefusal] = useState(null);   // { code, reason }
  const [copied, setCopied] = useState(false);
  // Only ever populated in the 2+ case. One profile is auto-selected and never
  // reaches state; zero becomes a refusal.
  const [choices, setChoices] = useState(null);   // Array | null

  const allowed = canSetUpAutopay(actualFunctionalRole, actualUser);
  const residentId = resident?.id;

  /** Mint for one chosen payer and show the URL. Shared by auto-select and the picker. */
  const mintFor = useCallback(async (billingProfileId) => {
    setLoading(true);
    setRefusal(null);
    try {
      const res = await fetchAutopayEnrollLink(base44, residentId, billingProfileId);
      if (!res.ok) {
        // Shown in the panel, not as a toast that vanishes: every refusal here
        // names something a person has to go and FIX (add a billing email,
        // place the resident, enable the LLC), so it needs to stay on screen
        // long enough to act on.
        setRefusal(res);
        return;
      }
      setChoices(null);
      setResult(res);
    } catch (err) {
      console.error("[set up autopay] mint failed:", err);
      toast({
        title: "Could not get enrollment link",
        description: err?.message || "Unexpected error",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [residentId, toast]);

  const handleOpen = useCallback(async (nextOpen) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCopied(false);
      return;
    }
    // Re-fetch on every open rather than caching in state: the server is the
    // authority on whether this resident is still enrollable, and a resident
    // discharged — or a billing profile ended — in another tab since the last
    // click must not hand out a live-looking link.
    setLoading(true);
    setResult(null);
    setRefusal(null);
    setChoices(null);
    try {
      const list = await fetchAutopayBillingProfiles(base44, residentId);
      const profiles = list.ok ? list.profiles : [];

      // Zero is a real answer, not an error. It means this resident has no
      // active billing profile at all — there is nothing to bind an
      // authorization to — so it is stated plainly rather than as a failed
      // request.
      if (profiles.length === 0) {
        setRefusal({ code: "no_billing_profile", reason: AUTOPAY_ENROLL_REASONS.no_billing_profile });
        return;
      }
      // One payer is not a choice. Mint straight through — asking would be a
      // prompt whose only answer is already known.
      if (profiles.length === 1) {
        await mintFor(profiles[0].billingProfileId);
        return;
      }
      setChoices(profiles);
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
  }, [residentId, toast, mintFor]);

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

          {/* The picker — only ever rendered when there is a genuine choice.
              Each row LEADS WITH THE PAYER ALIAS, so the thing being chosen is
              the payer staff already say out loud: "MasterCare Long-Term",
              "Private Pay (Resident's Portion)". The billing contact's name and
              type sit underneath, and they carry the case the alias cannot: two
              profiles on the SAME alias — a daughter and a payee service — read
              identically on the top line, and only the contact separates them.
              Every payer type appears here; the category is a label, never a
              filter. */}
          {!loading && !result && choices && (
            <>
              <p className="text-[11px] leading-snug text-muted-foreground">
                This resident has more than one payer. Pick which one is
                authorizing the automatic payments — the link is bound to that
                payer and charges only their invoices.
              </p>
              <div className="space-y-1">
                {choices.map((c) => (
                  <button
                    key={c.billingProfileId}
                    type="button"
                    onClick={() => mintFor(c.billingProfileId)}
                    className="w-full rounded-md border border-border p-2 text-left hover:bg-accent"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium">
                        {c.payerAliasName || c.payerName || "Unnamed payer"}
                      </span>
                      {c.hasActiveAutopay && (
                        <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                          Already on autopay
                        </span>
                      )}
                    </div>
                    {/* The contact line. Present on every row rather than only
                        on same-alias collisions, so two rows are always read
                        the same way instead of one of them growing an extra
                        line the other lacks. */}
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {c.billingContactName || c.payerName || "No billing contact named"}
                      {c.billingContactType ? ` · ${c.billingContactType}` : ""}
                      {c.payerAliasCategory ? ` · ${c.payerAliasCategory}` : ""}
                    </div>
                    {/* Surfaced BEFORE the click, because a profile with no
                        email mints nothing — mint_autopay_enroll_link checks
                        this same field and refuses. Better to see it on the row
                        than as a refusal after choosing. */}
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {c.resolvedEmail || (
                        <span className="text-amber-700">No billing email on file</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </>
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
                {/* The payer is named on screen because the link is BOUND to
                    them: it enrolls this payer's balance and no other, and a
                    reused link carries whatever binding it already had. Staff
                    about to read a URL down a phone should be able to see whose
                    authorization it collects. */}
                {result.payerName ? (
                  <>
                    Bound to <span className="font-medium">{result.payerName}</span> — this
                    link authorizes automatic payments for that payer only.{" "}
                  </>
                ) : null}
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
