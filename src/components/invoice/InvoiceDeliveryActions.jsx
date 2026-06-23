import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { Send, X, Upload, RotateCw, HandCoins } from "lucide-react";
import { reportDeliveryFailure, friendlyDeliveryError } from "@/lib/invoiceDeliveryErrors";

export default function InvoiceDeliveryActions({ invoice, onActionComplete }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [isProcessing, setIsProcessing] = useState(false);

  const deliveryStatus = invoice?.delivery_status || "not_sent";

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

  // Cancel Scheduled Send
  const handleCancel = async () => {
    setIsProcessing(true);
    try {
      const res = await base44.functions.invoke("cancelInvoiceSend", {
        invoice_id: invoice.id,
      });
      if (res.data?.success) {
        toast({ title: "Send cancelled" });
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
        onActionComplete?.();
      } else {
        const friendly = friendlyDeliveryError(res.data?.error);
        // eslint-disable-next-line no-console
        console.error("[invoice cancel] failed:", res.data?.error);
        toast({ title: "Cancel failed", description: friendly, variant: "destructive" });
      }
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice cancel");
      toast({ title: "Cancel failed", description: friendly, variant: "destructive" });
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

  // Resend (retry failed)
  const handleResend = async () => {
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
        console.error("[invoice resend] failed:", res.data?.error);
        toast({ title: "Send failed", description: friendly, variant: "destructive" });
      }
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice resend");
      toast({ title: "Send failed", description: friendly, variant: "destructive" });
    }
    setIsProcessing(false);
  };

  return (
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
        <Button size="sm" variant="outline" onClick={handleMarkUploaded} disabled={isProcessing}>
          <Upload className="w-3 h-3 mr-1" />
          Mark Uploaded
        </Button>
      )}

      {deliveryStatus === "failed" && (
        <Button size="sm" variant="outline" onClick={handleResend} disabled={isProcessing}>
          <RotateCw className="w-3 h-3 mr-1" />
          Retry
        </Button>
      )}

      {deliveryStatus === "sent" && (
        <Button size="sm" variant="outline" onClick={handleResend} disabled={isProcessing}>
          <RotateCw className="w-3 h-3 mr-1" />
          Resend
        </Button>
      )}
    </div>
  );
}