import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { Send, X, Upload, RotateCw, HandCoins, Download, Mail } from "lucide-react";
import { reportDeliveryFailure, friendlyDeliveryError } from "@/lib/invoiceDeliveryErrors";
import { getDeliveryCapability } from "@/lib/deliveryCapability";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { Input } from "@/components/ui/input";
import {
  getDeliveryEmailEditState, validateDeliveryEmail, buildDeliveryEmailUpdate,
  buildDeliveryEmailFieldChanges, isSameDeliveryEmail,
} from "@/lib/invoiceDeliveryEmail";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export default function InvoiceDeliveryActions({ invoice, onActionComplete }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [isProcessing, setIsProcessing] = useState(false);
  // When the server's repeat-send guard answers 409 on a Resend, ask the user
  // before sending the already-emailed invoice again. { sent_at } or null.
  const [resendPrompt, setResendPrompt] = useState(null);
  // TKT-01054: the address an invoice is emailed to, editable after the invoice
  // exists. Delivery only - see src/lib/invoiceDeliveryEmail.js.
  const [emailDraft, setEmailDraft] = useState(null); // null = not editing
  const [emailError, setEmailError] = useState("");

  const deliveryStatus = invoice?.delivery_status || "not_sent";

  // Payer capability gate. PayerAlias is a tiny table; fetch it once under a
  // shared query key so every rendered row reuses the same cached result instead
  // of firing a request each. requires_manual_portal_upload lives on the alias,
  // so we resolve the invoice's alias and let getDeliveryCapability() decide
  // whether an electronic Resend is even possible. This is the SAME rule any
  // future email-delivery action should call — see src/lib/deliveryCapability.js.
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases-all"],
    queryFn: () => listAll("PayerAlias", "alias"),
    staleTime: 5 * 60 * 1000,
  });
  const payerAlias = useMemo(
    () => payerAliases.find((a) => a.id === invoice?.payer_alias_id) || null,
    [payerAliases, invoice?.payer_alias_id],
  );
  const capability = useMemo(
    () => getDeliveryCapability(invoice, payerAlias),
    [invoice, payerAlias],
  );

  // Send Now (bypass delay)
  const handleSendNow = async () => {
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("resendInvoice", {
        invoice_id: invoice.id,
        sendNow: true,
      });
      if (res.data?.success) {
        toast({ title: "Invoice sent" });
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
        onActionComplete?.();
      } else if (res.data?.code === "possibly_sent") {
        // A parked / unknown-outcome invoice (e.g. manual_delivery_required): a
        // previous send MAY have gone out. Ask before sending again — same
        // confirm path as Resend, but this one re-tries as Send Now.
        setResendPrompt({ kind: "sendnow", sent_at: res.data?.sent_at ?? null, message: res.data?.error });
      } else if (res.data?.code === "already_sent") {
        // A definite prior send. Send Now never overrides that (Resend's job).
        toast({ title: "Not sent", description: res.data?.error || "Already emailed — not sent again." });
      } else {
        const friendly = friendlyDeliveryError(res.data?.error);
        // eslint-disable-next-line no-console
        console.error("[invoice send] failed:", res.data?.error);
        toast({ title: "Send failed", description: friendly, variant: "destructive" });
      }
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice send");
      toast({ title: "Send failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // Cancel Scheduled Send. There is no `cancelInvoiceSend` backend function (the
  // old invoke threw the generic "Failed to send" error on every click). De-queue
  // with a direct entity update — the same proven pattern as handleMarkUploaded.
  // send-invoices only picks up delivery_status === "queued" with a due
  // scheduled_send_at, so clearing both takes the invoice out of the send queue
  // and restores "Send Now" (not_sent renders Send Now again). Financial fields
  // (total/balance/amount_paid/credits_applied) and invoice `status` are untouched.
  const handleCancel = async () => {
    setIsProcessing(true);
    try {
      const user = await resolveCurrentActor(base44);
      const now = new Date().toISOString();
      await base44.entities.AccountingInvoice.update(invoice.id, {
        delivery_status: "not_sent",
        scheduled_send_at: null,
        last_edited_by_email: user?.email,
        last_edited_at: now,
      });
      await logBillingAudit({
        resident_id: invoice.resident_id,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: "delivery_cancelled",
        notes: `Cancelled scheduled delivery for invoice #${invoice.number}`,
        performed_by: displayActor(user),
      });
      toast({ title: "Delivery cancelled" });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      onActionComplete?.();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[invoice cancel] failed:", err);
      toast({ title: "Failed to cancel delivery", description: err?.message, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // TKT-01054 - set or correct the address this invoice is emailed to.
  //
  // An invoice created with no payer email sits in manual_delivery_required,
  // where "Send Now" appears only once delivery_email is set, and nothing could
  // set it: InvoiceFormDialog hides the field when editing. The only ways out
  // were voiding and re-creating the invoice, or marking it manually delivered.
  //
  // The payload comes from buildDeliveryEmailUpdate, which whitelists the
  // address and the last-edited stamps, so no amount, status, period or payer
  // field can be written from here.
  const emailEdit = useMemo(
    () => getDeliveryEmailEditState(invoice, payerAlias),
    [invoice, payerAlias],
  );

  const handleSaveDeliveryEmail = async () => {
    const check = validateDeliveryEmail(emailDraft);
    if (!check.ok) { setEmailError(check.error); return; }
    if (isSameDeliveryEmail(emailEdit.current, check.email)) { setEmailDraft(null); setEmailError(""); return; }
    setIsProcessing(true);
    try {
      const user = await resolveCurrentActor(base44);
      const previous = emailEdit.current;
      await base44.entities.AccountingInvoice.update(
        invoice.id,
        buildDeliveryEmailUpdate(check.email, user?.email),
      );
      await logBillingAudit({
        resident_id: invoice.resident_id,
        entity_type: "Invoice",
        entity_id: invoice.id,
        action: previous ? "delivery_email_changed" : "delivery_email_added",
        notes: `${previous ? "Changed" : "Added"} delivery email for invoice #${invoice.number}`,
        performed_by: displayActor(user),
        field_changes: buildDeliveryEmailFieldChanges(previous, check.email),
      });
      toast({ title: previous ? "Delivery email updated" : "Delivery email added" });
      setEmailDraft(null);
      setEmailError("");
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      onActionComplete?.();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[invoice delivery email] failed:", err);
      setEmailError(err?.message || "Could not save the email address.");
      toast({ title: "Failed to save the email address", description: err?.message, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // Mark as Uploaded (portal). Portal invoices have no delivery_email, so there
  // is nothing to send — this just records that the invoice was manually
  // uploaded to the payer's portal. Direct entity update mirroring the proven
  // PortalSubmissionQueue.jsx pattern; the (now-removed) markInvoiceUploaded
  // backend invoke had no strangler RPC route and threw a generic "Failed to
  // send" error on every portal invoice.
  const handleMarkUploaded = async () => {
    setIsProcessing(true);
    try {
      const user = await base44.auth.me();
      const now = new Date().toISOString();
      await base44.entities.AccountingInvoice.update(invoice.id, {
        delivery_status: "portal_uploaded",
        delivered_at: now,
        delivered_by: user.email,
        delivery_method: "portal_upload",
        last_edited_by_email: user.email,
        last_edited_at: now,
      });
      toast({ title: "Marked as uploaded" });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      onActionComplete?.();
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice mark uploaded");
      toast({ title: "Update failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // Mark Manually Delivered (in-person / paper / out-of-band)
  const handleMarkManuallyDelivered = async () => {
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("markInvoiceManuallyDelivered", {
        invoice_id: invoice.id,
      });
      if (res.data?.success) {
        toast({ title: "Marked as manually delivered" });
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
        onActionComplete?.();
      } else {
        const friendly = friendlyDeliveryError(res.data?.error);
        // eslint-disable-next-line no-console
        console.error("[invoice mark manually delivered] failed:", res.data?.error);
        toast({ title: "Update failed", description: friendly, variant: "destructive" });
      }
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice mark manually delivered");
      toast({ title: "Update failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // Resend — re-send an already-emailed invoice. Routed through the send-invoices
  // edge function with require_prior_send:true (which returns a structured 422
  // { error } when there is no prior send) and WITHOUT force_real, so this send
  // respects app_config.email_sandbox exactly like every other send path. While
  // the sandbox is on, the resend is redirected to bookkeeping rather than the
  // payer — the same contract the scheduled sweep and every other sender honour.
  // Report a resend result the same way whether it came from the first attempt
  // or the confirmed one.
  const reportResend = (res) => {
    if (res.data?.success) {
      toast({
        title: "Invoice resent",
        description: res.data.sandbox
          ? "Email sandbox is on — sent to bookkeeping, not the payer."
          : undefined,
      });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      onActionComplete?.();
      return;
    }
    const serverMsg = res.data?.error;
    const description = serverMsg ? String(serverMsg) : friendlyDeliveryError(serverMsg);
    // eslint-disable-next-line no-console
    console.error("[invoice resend] failed:", res.data?.error);
    toast({ title: "Resend failed", description, variant: "destructive" });
  };

  // Resend. First attempt carries NO confirm_resend, so the server's repeat-send
  // guard answers 409 { code:"already_sent", sent_at } for an invoice already
  // emailed — then we ask before sending it again. An OLD function with no guard
  // simply sends (no 409), which is the pre-existing behaviour.
  const handleResend = async () => {
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("resendInvoice", {
        invoice_id: invoice.id,
        resend: true,
      });
      if (res.data?.code === "already_sent" || res.data?.code === "possibly_sent") {
        setResendPrompt({ kind: "resend", sent_at: res.data?.sent_at ?? invoice?.delivered_at ?? null, message: res.data?.error });
      } else {
        reportResend(res);
      }
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice resend");
      toast({ title: "Resend failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // The user confirmed the "send it again?" prompt. Re-tries as Send Now or
  // Resend depending on which button opened the prompt; confirmResend is the
  // ONLY place the front end sets it.
  const handleConfirmResend = async () => {
    const kind = resendPrompt?.kind;
    setResendPrompt(null);
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("resendInvoice",
        kind === "sendnow"
          ? { invoice_id: invoice.id, sendNow: true, confirmResend: true }
          : { invoice_id: invoice.id, resend: true, confirmResend: true });
      reportResend(res);
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice resend");
      toast({ title: "Resend failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  const resendPromptWhen = (() => {
    const v = resendPrompt?.sent_at;
    if (!v) return "";
    try {
      return ` on ${new Date(v).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" })}`;
    } catch { return ""; }
  })();

  // Retry a FAILED send — requeue for the delivery sweep (~15 min). A failed
  // invoice may never have sent successfully, so this must NOT carry the
  // require_prior_send guard; it is a retry of the original delivery, not a
  // re-send of a delivered one. Unchanged from the prior behaviour.
  const handleRetry = async () => {
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("resendInvoice", {
        invoice_id: invoice.id,
        sendNow: false,
      });
      if (res.data?.success) {
        toast({ title: "Invoice rescheduled for 15 minutes" });
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
        onActionComplete?.();
      } else {
        const friendly = friendlyDeliveryError(res.data?.error);
        // eslint-disable-next-line no-console
        console.error("[invoice retry] failed:", res.data?.error);
        toast({ title: "Send failed", description: friendly, variant: "destructive" });
      }
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice retry");
      toast({ title: "Send failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  // Download PDF — the portal path's first step (download, then upload to the
  // payer portal). Reuses the read-only generateInvoiceDocument generator and the
  // same base64 -> blob -> download flow as ManualDeliveryQueue.
  const handleDownloadPdf = async () => {
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("generateInvoiceDocument", {
        invoice_id: invoice.id,
      });
      const b64 = res.data?.pdf_base64;
      if (!b64) throw new Error(res.data?.error || "PDF not returned");
      const byteChars = atob(b64);
      const byteNums = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) byteNums[i] = byteChars.charCodeAt(i);
      const blob = new Blob([new Uint8Array(byteNums)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Invoice-${invoice.number || invoice.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice download pdf");
      toast({ title: "Download failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  return (
    <>
    <AlertDialog open={!!resendPrompt} onOpenChange={(o) => { if (!o) setResendPrompt(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Send this invoice again?</AlertDialogTitle>
          <AlertDialogDescription>
            {resendPrompt?.message
              ? `${resendPrompt.message}.`
              : `This invoice was already emailed${resendPromptWhen}. Send it again?`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirmResend}>Send again</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <div className="flex flex-wrap items-center gap-2">
      {(deliveryStatus === "not_sent" || deliveryStatus === "queued") && (
        <>
          <Button size="sm" variant="outline" onClick={handleSendNow} disabled={isProcessing}>
            <Send className="w-3 h-3 mr-1" />
            Send Now
          </Button>
          {deliveryStatus === "queued" && (
            <Button size="sm" variant="outline" onClick={handleCancel} disabled={isProcessing}>
              <X className="w-3 h-3 mr-1" />
              Cancel
            </Button>
          )}
        </>
      )}

      {/* manual_delivery_required: payer/profile had no email at create time.
          Show "Send Now" only if an email was added to the invoice after the
          fact (delivery_email is now non-null). Always show "Mark Manually
          Delivered" as the in-person / paper fallback so the invoice can be
          moved out of the queue without a fake email send. */}
      {/* TKT-01054 - add or correct the address this invoice is emailed to.
          Shown wherever an address can still matter (not_sent,
          manual_delivery_required, failed) and never for a portal-only payer,
          whose invoices are uploaded rather than emailed. Once an address is
          set, the existing "Send Now" above becomes available on its own. */}
      {emailEdit.editable && emailDraft === null && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => { setEmailDraft(emailEdit.current ?? ""); setEmailError(""); }}
          disabled={isProcessing}
        >
          <Mail className="w-3 h-3 mr-1" />
          {emailEdit.current ? "Edit email" : "Add email"}
        </Button>
      )}
      {emailEdit.editable && emailDraft !== null && (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <Input
            type="email"
            autoFocus
            className="h-8 w-56"
            placeholder="billing@example.com"
            value={emailDraft}
            aria-label="Delivery email address"
            aria-invalid={emailError ? "true" : undefined}
            onChange={(e) => { setEmailDraft(e.target.value); if (emailError) setEmailError(""); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); handleSaveDeliveryEmail(); }
              if (e.key === "Escape") { setEmailDraft(null); setEmailError(""); }
            }}
          />
          <Button size="sm" onClick={handleSaveDeliveryEmail} disabled={isProcessing}>Save</Button>
          <Button size="sm" variant="ghost" onClick={() => { setEmailDraft(null); setEmailError(""); }} disabled={isProcessing}>
            Cancel
          </Button>
          {emailError && <span role="alert" className="text-xs text-destructive">{emailError}</span>}
        </span>
      )}

      {deliveryStatus === "manual_delivery_required" && invoice?.delivery_email && (
        <Button size="sm" variant="outline" onClick={handleSendNow} disabled={isProcessing}>
          <Send className="w-3 h-3 mr-1" />
          Send Now
        </Button>
      )}
      {deliveryStatus === "manual_delivery_required" && (
        <Button size="sm" variant="outline" onClick={handleMarkManuallyDelivered} disabled={isProcessing}>
          <HandCoins className="w-3 h-3 mr-1" />
          Mark Manually Delivered
        </Button>
      )}

      {deliveryStatus === "portal_required" && (
        <>
          <Button size="sm" variant="outline" onClick={handleDownloadPdf} disabled={isProcessing}>
            <Download className="w-3 h-3 mr-1" />
            Download PDF
          </Button>
          <Button size="sm" variant="outline" onClick={handleMarkUploaded} disabled={isProcessing}>
            <Upload className="w-3 h-3 mr-1" />
            Mark Uploaded
          </Button>
        </>
      )}

      {/* Terminal non-email delivery states. Both previously rendered NOTHING —
          14 portal_uploaded and 75 manual_delivered rows had an empty action area
          (this is why Annie Mannix's ASC invoice showed no buttons at all). Neither
          is email-resendable (see EMAIL_RESENDABLE_STATUSES), so the only useful
          action is re-obtaining the PDF: to re-upload to the payer's portal, or to
          reprint a hand-delivered copy. */}
      {(deliveryStatus === "portal_uploaded" || deliveryStatus === "manual_delivered") && (
        <Button
          size="sm"
          variant="outline"
          onClick={handleDownloadPdf}
          disabled={isProcessing}
          title={capability.message || undefined}
        >
          <Download className="w-3 h-3 mr-1" />
          Download PDF
        </Button>
      )}

      {deliveryStatus === "failed" && (
        <Button size="sm" variant="outline" onClick={handleRetry} disabled={isProcessing}>
          <RotateCw className="w-3 h-3 mr-1" />
          Retry
        </Button>
      )}

      {/* Resend is offered ONLY when the payer can receive email AND a prior send
          exists to re-send (getDeliveryCapability). For a portal-upload-only payer
          — or an invoice with no prior send — Resend can never succeed, so we show
          the portal path instead: Download PDF, then Mark Uploaded. */}
      {deliveryStatus === "sent" && (
        capability.canResend ? (
          <Button size="sm" variant="outline" onClick={handleResend} disabled={isProcessing}>
            <RotateCw className="w-3 h-3 mr-1" />
            Resend
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={handleDownloadPdf} disabled={isProcessing} title={capability.message || undefined}>
              <Download className="w-3 h-3 mr-1" />
              Download PDF
            </Button>
            <Button size="sm" variant="outline" onClick={handleMarkUploaded} disabled={isProcessing} title={capability.message || undefined}>
              <Upload className="w-3 h-3 mr-1" />
              Mark Uploaded
            </Button>
          </>
        )
      )}
    </div>
    </>
  );
}