/**
 * GetPniPayLinkButton — the staff-facing, copy-only control that hands back a
 * resident's personal-needs checkout URL (https://sacseniorcarecrm.com/pay-pni/
 * <token>). Lives on the PNI Outstanding report and on the resident's PNI tab.
 *
 * The sibling of GetPayLinkButton and deliberately the same shape: same role
 * gate, same popover, same copy-only promise — it emails nobody, texts nobody,
 * and writes nothing to the resident's ledger.
 *
 * TWO THINGS DIFFER FROM THE INVOICE BUTTON.
 *
 * 1. THE LINK IS PER RESIDENT AND CARRIES NO AMOUNT. A PNI balance is a running
 *    account: purchases post, deposits land, owed moves. So the page quotes the
 *    LIVE figure when the family opens it, one token serves the whole life of
 *    the account, and the link does not expire — these get printed into
 *    statement PDFs that are opened months later.
 *
 * 2. THE EMAIL IS A NUDGE, NOT A GATE. This used to be a blocking prompt: the
 *    RPC returned 'no_recipient_email' for a resident with no address on file
 *    and minted nothing, so the link was unreachable for exactly the families
 *    hardest to contact. The RPC now always mints and reports `needs_email`
 *    instead. The link and its Copy button therefore appear IMMEDIATELY, and
 *    the ask for an address sits underneath as one dismissible line. It stays
 *    because capturing an address is still worth something — it is saved to
 *    the private-pay billing profile the PNI statement goes to — but the link is
 *    fully usable whether or not anyone ever answers it.
 */
import React, { useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link2, Copy, Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import {
  canGeneratePayLink,
  buildHostedCheckoutMap,
  LLC_HOSTED_CHECKOUT_QUERY_KEY,
} from "@/lib/invoicePayLink";
import { getPniPayLinkEligibility, fetchPniPayLink } from "@/lib/pniPayLink";

/**
 * @param {object} row - one get_pni_outstanding row (resident_id, resident_name,
 *   owed, llc_id).
 * @param {string} [triggerVariant] @param {string} [triggerClassName]
 * @param {string} [iconClassName] - the trigger's look. Defaults reproduce the
 *   PNI Outstanding report's compact table-cell button EXACTLY; the resident PNI
 *   tab passes its own header-row styling so the button matches its neighbours
 *   rather than importing the report's table styling into a card header.
 * @param {function} [onEmailSaved] - fired after an address is captured, so a
 *   host holding its own copy of the resident can refresh it.
 */
export default function GetPniPayLinkButton({
  row,
  triggerVariant = "ghost",
  triggerClassName = "h-7 text-xs gap-1 px-2",
  iconClassName = "w-3 h-3",
  onEmailSaved,
}) {
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);     // { url, reused, needsEmail, ... }
  const [copied, setCopied] = useState(false);

  // Nudge state. All three are about the OPTIONAL line under the link and none
  // of them can stop the link from rendering.
  const [emailOpen, setEmailOpen] = useState(false);   // input expanded
  const [emailInput, setEmailInput] = useState("");
  const [savingEmail, setSavingEmail] = useState(false);
  const [nudgeDismissed, setNudgeDismissed] = useState(false);
  const [savedEmail, setSavedEmail] = useState(null);  // brief confirmation

  // llc is a ~20-row table readable by `authenticated`. Shares the invoice
  // button's query key so one cached list serves every row on the page.
  const { data: llcs } = useQuery({
    queryKey: LLC_HOSTED_CHECKOUT_QUERY_KEY,
    queryFn: () => base44.entities.LLC.list("llc_id", 200),
    staleTime: 5 * 60 * 1000,
  });

  const allowed = canGeneratePayLink(actualFunctionalRole, actualUser);

  const hostedMap = llcs ? buildHostedCheckoutMap(llcs) : null;
  const hostedEnabled = hostedMap ? hostedMap[row?.llc_id] === true : undefined;
  const { eligible, reason } = getPniPayLinkEligibility(row, hostedEnabled);

  // Re-fetch on every open rather than caching the URL in state: the server is
  // the authority on whether this resident still owes anything, and a balance
  // settled in another tab must not hand out a live-looking link.
  const load = useCallback(async (email) => {
    const isSave = !!email;
    if (isSave) setSavingEmail(true); else setLoading(true);
    try {
      const res = await fetchPniPayLink(base44, row.resident_id, email ?? null);
      if (!res.ok) {
        // A save that fails (a typo caught by the RPC's shape check) must not
        // throw away a link that is already on screen and already valid.
        if (isSave) {
          toast({ title: "Email not saved", description: res.reason, variant: "destructive" });
          return;
        }
        setOpen(false);
        toast({ title: "No pay link", description: res.reason, variant: "destructive" });
        return;
      }
      setResult(res);
      if (isSave && res.emailSaveBlocked === "no_private_pay_profile") {
        toast({
          title: "Email not saved",
          description: `${res.residentName || "This resident"} has no private-pay billing profile. Add one on the Billing tab first.`,
          variant: "destructive",
        });
      }
      if (res.emailSaved) {
        setSavedEmail(res.recipientEmail);
        setEmailOpen(false);
        setEmailInput("");
        onEmailSaved?.(res.recipientEmail);
        toast({
          title: "Email saved",
          description: `${res.recipientEmail} is now on ${res.residentName}'s private-pay billing profile.`,
        });
      }
    } catch (err) {
      console.error("[get pni pay link] failed:", err);
      if (isSave) {
        toast({ title: "Email not saved", description: err?.message || "Unexpected error", variant: "destructive" });
        return;
      }
      setOpen(false);
      toast({
        title: "Could not get pay link",
        description: err?.message || "Unexpected error",
        variant: "destructive",
      });
    } finally {
      if (isSave) setSavingEmail(false); else setLoading(false);
    }
  }, [row?.resident_id, toast, onEmailSaved]);

  const handleOpen = useCallback(async (nextOpen) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCopied(false);
      setEmailOpen(false);
      setEmailInput("");
      setNudgeDismissed(false);
      setSavedEmail(null);
      setResult(null);
      return;
    }
    setResult(null);
    setSavedEmail(null);
    await load(null);
  }, [load]);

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

  const trigger = (
    <Button variant={triggerVariant} size="sm" className={triggerClassName} disabled={!eligible}>
      <Link2 className={iconClassName} />
      Pay Link
    </Button>
  );

  // A disabled button swallows pointer events, so the tooltip hangs off a
  // wrapper rather than the button itself.
  if (!eligible) {
    return (
      <TooltipProvider delayDuration={150}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">{trigger}</span>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs max-w-[220px]">{reason}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  const showNudge = !!result?.needsEmail && !nudgeDismissed;
  // No private-pay profile: there is nowhere to put an address, so say so
  // instead of asking (Troy, 2026-10-17). No profile is ever created from here.
  const showNoProfile = result?.hasPrivatePayProfile === false;

  return (
    <Popover open={open} onOpenChange={handleOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-3">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              PNI Pay Link{row?.resident_name ? ` — ${row.resident_name}` : ""}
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

          {!loading && result && (
            <>
              {/* THE LINK COMES FIRST AND UNCONDITIONALLY. Nothing below can
                  hide it, disable it, or make it wait on an answer. */}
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
                Copy-only — nothing was emailed. The page shows whatever is owed at the
                moment the family opens it, so this link stays correct as purchases and
                deposits post. It does not expire.
              </p>

              {showNoProfile && (
                <div className="rounded-md border border-dashed border-amber-200 bg-amber-50/60 px-2 py-1.5">
                  <p className="text-[11px] leading-snug text-amber-900">
                    No private-pay profile — add one on the resident's Billing tab
                    before an email can be saved for PNI statements.
                  </p>
                </div>
              )}

              {/* THE NUDGE. Optional, dismissible, and underneath — an address
                  is useful (it is saved to the private-pay billing profile, the
                  PNI statement's recipient) but the link above works without one. */}
              {showNudge && !emailOpen && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-dashed border-amber-200 bg-amber-50/60 px-2 py-1.5">
                  <p className="text-[11px] leading-snug text-amber-900">
                    No email on file —{" "}
                    <button
                      type="button"
                      className="underline underline-offset-2 font-medium hover:text-amber-950"
                      onClick={() => setEmailOpen(true)}
                    >
                      add one?
                    </button>
                  </p>
                  <button
                    type="button"
                    aria-label="Dismiss"
                    className="text-amber-700/70 hover:text-amber-900 shrink-0"
                    onClick={() => setNudgeDismissed(true)}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

              {showNudge && emailOpen && (
                <form
                  className="space-y-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const value = emailInput.trim();
                    if (value) load(value);
                  }}
                >
                  <div className="flex items-center gap-2">
                    <Input
                      type="email"
                      required
                      autoFocus
                      placeholder="family@example.com"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      className="h-8 text-xs"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      className="h-8 shrink-0"
                      disabled={!emailInput.trim() || savingEmail}
                    >
                      {savingEmail ? <Loader2 className="w-3 h-3 animate-spin" /> : "Save"}
                    </Button>
                    <button
                      type="button"
                      aria-label="Cancel"
                      className="text-muted-foreground hover:text-foreground shrink-0"
                      onClick={() => { setEmailOpen(false); setEmailInput(""); }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    Saved to the resident's private-pay billing profile — the PNI statement
                    goes to it, and so do that profile's invoices.
                  </p>
                </form>
              )}

              {savedEmail && (
                <p className="text-[11px] leading-snug text-emerald-700 flex items-center gap-1">
                  <Check className="w-3 h-3 shrink-0" />
                  {savedEmail} saved to the private-pay billing profile.
                </p>
              )}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
