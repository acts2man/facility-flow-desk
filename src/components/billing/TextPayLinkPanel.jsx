/**
 * TextPayLinkPanel — "Text this link", the send-by-SMS half of TKT-01060.
 *
 * Lives INSIDE the existing <GetPayLinkButton> popover rather than as a new
 * button on each surface. Three reasons:
 *   1. GetPayLinkButton is already rendered on BOTH surfaces the ticket names
 *      (the invoice list row and the invoice detail drawer), so one component
 *      gives both without editing either page.
 *   2. src/components/billing/InvoiceList.jsx is a protected path. Putting the
 *      control here means the feature ships without touching it.
 *   3. The popover has already minted the link, so texting reuses that exact
 *      token instead of asking for a second one. One debt, one live link —
 *      the reuse promise GetPayLinkButton makes in its own header.
 *
 * NOT RENDERED TODAY. The parent only mounts this when SMS_FEATURE_ENABLED is
 * true, and it is false because the CRM has no SMS provider. See
 * src/lib/invoiceSms.js for the two-step turn-on. The server refuses
 * independently, so a mis-flip shows a clear "not set up" message rather than
 * sending anything.
 */
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MessageSquare, Loader2, Check, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import {
  composePayLinkSms,
  formatPhone,
  normalizePhone,
  smsSegments,
  SMS_FEATURE_ENABLED,
} from "@/lib/invoiceSms";
import { fetchSmsRecipients, sendPayLinkSms, smsRecipientsQueryKey } from "@/lib/invoiceSmsApi";

const TYPED = "__typed__";

export default function TextPayLinkPanel({
  invoice,
  resident = null,
  url,
  allowed,
  eligible,
  eligibilityReason,
  isInsurance = false,
}) {
  const { toast } = useToast();
  const [choice, setChoice] = useState("");
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState(null);

  const residentId = invoice?.resident_id ?? resident?.id ?? null;

  const { data: recipients = [], isLoading } = useQuery({
    queryKey: smsRecipientsQueryKey(residentId),
    queryFn: () => fetchSmsRecipients(residentId),
    enabled: !!residentId && SMS_FEATURE_ENABLED,
    staleTime: 60 * 1000,
  });

  // Preselect the first known number once they load, but never overwrite a
  // choice the person has already made.
  const effectiveChoice = choice || (recipients[0]?.e164 ?? TYPED);

  const phone = effectiveChoice === TYPED ? typed : effectiveChoice;
  const normalized = normalizePhone(phone);

  // The preview is composed by the SAME function that composes the send, so
  // what is shown is byte-identical to what would go out.
  const text = useMemo(
    () => (url ? composePayLinkSms({ invoice, resident, url }) : ""),
    [invoice, resident, url],
  );
  const count = useMemo(() => smsSegments(text), [text]);

  const handleSend = async () => {
    setSending(true);
    try {
      const res = await sendPayLinkSms({
        invoice,
        resident,
        url,
        phone,
        allowed,
        eligible,
        eligibilityReason,
      });
      if (!res.ok) {
        toast({ title: "Not sent", description: res.reason, variant: "destructive" });
        return;
      }
      setSentTo(normalized.e164);
      toast({
        title: "Text sent",
        description: `Pay link texted to ${formatPhone(normalized.e164)}.`,
      });
    } finally {
      setSending(false);
    }
  };

  if (!SMS_FEATURE_ENABLED) return null;
  if (!allowed || !eligible || !url) return null;

  if (sentTo) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-2">
        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <p className="text-[11px] leading-snug text-emerald-900">
          Texted to {formatPhone(sentTo)}.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 border-t pt-2">
      <Label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Text this link
      </Label>

      {isInsurance && (
        <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-[11px] leading-snug text-amber-900">
            Confirm the family should pay this before texting it.
          </p>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Loading numbers…
        </div>
      ) : (
        <select
          className="w-full h-8 rounded-md border bg-background px-2 text-xs"
          value={effectiveChoice}
          onChange={(e) => setChoice(e.target.value)}
        >
          {recipients.map((r) => (
            <option key={r.e164} value={r.e164}>
              {r.display} — {r.label}
            </option>
          ))}
          <option value={TYPED}>Another number…</option>
        </select>
      )}

      {effectiveChoice === TYPED && (
        <Input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="(555) 123-4567"
          inputMode="tel"
          className="h-8 text-xs"
        />
      )}

      {phone && !normalized.ok && (
        <p className="text-[11px] text-destructive">{normalized.reason}</p>
      )}

      <div className="rounded-md bg-muted/40 p-2">
        <p className="whitespace-pre-wrap break-words text-[11px] leading-snug">{text}</p>
      </div>
      <p className="text-[10px] text-muted-foreground">
        {count.length} characters · {count.segments} text{count.segments === 1 ? "" : "s"}
        {count.encoding === "UCS-2" ? " · unicode" : ""}
      </p>

      <Button
        size="sm"
        className="h-8 w-full"
        disabled={!normalized.ok || sending}
        onClick={handleSend}
      >
        {sending ? (
          <>
            <Loader2 className="w-3 h-3 mr-1 animate-spin" />
            Sending…
          </>
        ) : (
          <>
            <MessageSquare className="w-3 h-3 mr-1" />
            Send text
          </>
        )}
      </Button>
    </div>
  );
}
