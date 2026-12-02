/**
 * GetPayLinkButton — "Get Pay Link", the staff-facing copy-only control that
 * hands back this invoice's hosted-checkout URL (https://sacseniorcarecrm.com/
 * pay/<token>) so it can be read to a family over the phone or pasted into a
 * message somebody writes themselves.
 *
 * EMAILS NOBODY, and that is the whole point of it existing separately from the
 * "Send Now" action next to it: this button does not touch the invoice row. It
 * replaces hand-written INSERTs into invoice_pay_link.
 *
 * It was copy-only until TKT-01060 asked for invoices to be textable. The
 * "Text this link" section (<TextPayLinkPanel>) is mounted below the copy row
 * and texts the SAME token rather than minting a second one. It renders nothing
 * until an SMS provider is configured, so for now this really is still
 * copy-only on screen.
 *
 * ONE COMPONENT, TWO SURFACES. Rendered in the invoice list row action cluster
 * (compact icon+label, `variant="row"`) and in the invoice detail drawer
 * (standard sm/outline button, `variant="detail"`). Only the trigger's chrome
 * differs — the eligibility rules, the role gate, the caution and the panel are
 * one code path, all sourced from src/lib/invoicePayLink.js.
 *
 * REUSE. The endpoint returns the invoice's EXISTING live token when it has
 * one, so clicking this repeatedly yields the same URL rather than a pile of
 * live links for one debt. The panel says so ("Existing link") when it happens,
 * because a button that looks like it did nothing invites a second click.
 */
import React, { useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link2, Copy, Check, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import TextPayLinkPanel from "@/components/billing/TextPayLinkPanel";
import {
  canGeneratePayLink,
  getPayLinkEligibility,
  fetchInvoicePayLink,
  buildHostedCheckoutMap,
  LLC_HOSTED_CHECKOUT_QUERY_KEY,
  INSURANCE_CAUTION,
} from "@/lib/invoicePayLink";

export default function GetPayLinkButton({ invoice, variant = "row" }) {
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);   // { url, isInsurance, reused }
  const [copied, setCopied] = useState(false);

  // llc is a ~20-row table readable by `authenticated`. One shared cached list
  // serves every rendered row rather than a request per invoice — the same
  // approach InvoiceDeliveryActions takes with ["payer-aliases-all"].
  const { data: llcs } = useQuery({
    queryKey: LLC_HOSTED_CHECKOUT_QUERY_KEY,
    queryFn: () => base44.entities.LLC.list("llc_id", 200),
    staleTime: 5 * 60 * 1000,
  });

  const allowed = canGeneratePayLink(actualFunctionalRole, actualUser);

  // undefined while the LLC list loads, so getPayLinkEligibility can tell
  // "still loading" apart from "genuinely disabled".
  const hostedMap = llcs ? buildHostedCheckoutMap(llcs) : null;
  const hostedEnabled = hostedMap ? hostedMap[invoice?.llc_id] === true : undefined;

  const { eligible, reason } = getPayLinkEligibility(invoice, hostedEnabled);

  const handleOpen = useCallback(async (nextOpen) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCopied(false);
      return;
    }
    // Re-fetch on every open rather than caching the URL in state: the server
    // is the authority on whether this invoice is still payable, and an invoice
    // paid in another tab since the last click must not hand out a live-looking
    // link.
    setLoading(true);
    setResult(null);
    try {
      const res = await fetchInvoicePayLink(base44, invoice.id);
      if (!res.ok) {
        setOpen(false);
        toast({ title: "No pay link", description: res.reason, variant: "destructive" });
        return;
      }
      setResult(res);
    } catch (err) {
      setOpen(false);
      console.error("[get pay link] failed:", err);
      toast({
        title: "Could not get pay link",
        description: err?.message || "Unexpected error",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [invoice?.id, toast]);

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

  const isRow = variant === "row";

  const trigger = isRow ? (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 text-xs gap-1 px-2"
      disabled={!eligible}
    >
      <Link2 className="w-3 h-3" />
      Pay Link
    </Button>
  ) : (
    <Button variant="outline" size="sm" disabled={!eligible}>
      <Link2 className="w-3 h-3 mr-1" />
      Get Pay Link
    </Button>
  );

  // A disabled button swallows pointer events, so the tooltip has to hang off a
  // wrapper rather than the button itself.
  if (!eligible) {
    return (
      <TooltipProvider delayDuration={150}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">{trigger}</span>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs max-w-[220px]">
            {reason}
          </TooltipContent>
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
              Pay Link {invoice?.number ? `— ${invoice.number}` : ""}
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
              {result.isInsurance && (
                <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <p className="text-[11px] leading-snug text-amber-900">{INSURANCE_CAUTION}</p>
                </div>
              )}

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
                Copy-only — nothing was emailed. This link stays valid until the
                invoice is paid.
              </p>

              {/*
                TKT-01060: texting the SAME token this panel just minted, rather
                than a second link for one debt. Renders nothing until an SMS
                provider exists (SMS_FEATURE_ENABLED in src/lib/invoiceSms.js),
                so today this changes no screen.
              */}
              <TextPayLinkPanel
                invoice={invoice}
                url={result.url}
                allowed={allowed}
                eligible={eligible}
                eligibilityReason={reason}
                isInsurance={result.isInsurance}
              />
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
