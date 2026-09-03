/**
 * GetPniPayLinkButton — "Pay Link" on the PNI Outstanding report, the staff-
 * facing copy-only control that hands back a resident's personal-needs checkout
 * URL (https://sacseniorcarecrm.com/pay-pni/<token>).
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
 * 2. THE EMAIL PROMPT. Several residents who owe money have no recipient email
 *    on file — the same gap that blocks their statement. The RPC returns
 *    'no_recipient_email' rather than minting a link nobody can be sent; this
 *    component then asks for one and retries, and the RPC saves it to
 *    resident.responsible_party_email, un-blocking the statement too.
 */
import React, { useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link2, Copy, Check, Loader2, Mail } from "lucide-react";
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

export default function GetPniPayLinkButton({ row }) {
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);     // { url, reused, ... }
  const [needsEmail, setNeedsEmail] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [copied, setCopied] = useState(false);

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
    setLoading(true);
    try {
      const res = await fetchPniPayLink(base44, row.resident_id, email ?? null);
      if (res.needsEmail) {
        setNeedsEmail(true);
        setResult(null);
        return;
      }
      if (!res.ok) {
        setOpen(false);
        toast({ title: "No pay link", description: res.reason, variant: "destructive" });
        return;
      }
      setNeedsEmail(false);
      setResult(res);
      if (res.emailSaved) {
        toast({
          title: "Email saved",
          description: `${res.recipientEmail} is now on file for ${res.residentName}.`,
        });
      }
    } catch (err) {
      setOpen(false);
      console.error("[get pni pay link] failed:", err);
      toast({
        title: "Could not get pay link",
        description: err?.message || "Unexpected error",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [row?.resident_id, toast]);

  const handleOpen = useCallback(async (nextOpen) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCopied(false);
      setNeedsEmail(false);
      setEmailInput("");
      setResult(null);
      return;
    }
    setResult(null);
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
    <Button variant="ghost" size="sm" className="h-7 text-xs gap-1 px-2" disabled={!eligible}>
      <Link2 className="w-3 h-3" />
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

          {/* The email prompt. Not an error — it is the missing fact, asked for
              once. Saving it also un-blocks this resident's PNI statement,
              which reads the same column. */}
          {!loading && needsEmail && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                const value = emailInput.trim();
                if (value) load(value);
              }}
            >
              <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2">
                <Mail className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-[11px] leading-snug text-amber-900">
                  No recipient email on file for this resident. Add one and we'll save it
                  to their record — it also un-blocks their PNI statement.
                </p>
              </div>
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
                <Button type="submit" size="sm" className="h-8 shrink-0" disabled={!emailInput.trim()}>
                  Save &amp; get link
                </Button>
              </div>
            </form>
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
                Copy-only — nothing was emailed. The page shows whatever is owed at the
                moment the family opens it, so this link stays correct as purchases and
                deposits post. It does not expire.
              </p>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
