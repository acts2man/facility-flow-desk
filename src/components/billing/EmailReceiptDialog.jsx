/**
 * EmailReceiptDialog — emails a payment receipt PDF via the read-only
 * `render-payment-receipt` Edge Function (email_to path). Shared by
 * PaymentHistory and InvoiceDrawer so both "Email Receipt" actions behave
 * identically.
 *
 * The recipient input pre-fills with the best email on file (see call sites),
 * but the operator can override it. A standing sandbox note is always shown:
 * the frontend cannot reliably know the backend's sandbox flag (it lives in
 * app_config.email_sandbox and isn't read client-side), so per spec we always
 * warn that sandboxed delivery redirects to the bookkeeping inbox. The actual
 * resolved recipient is reported back from the function on success.
 */
import React, { useState, useEffect } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mail, Loader2, Info } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { emailPaymentReceipt } from "@/lib/paymentReceipt";

export default function EmailReceiptDialog({
  open,
  onOpenChange,
  payment,
  groupByReference,
  allPayments = [],
  defaultEmail = "",
}) {
  const { toast } = useToast();
  const [email, setEmail] = useState(defaultEmail || "");
  const [sending, setSending] = useState(false);

  // Re-seed the input each time the dialog opens for a new payment/default.
  useEffect(() => {
    if (open) setEmail(defaultEmail || "");
  }, [open, defaultEmail, payment?.id]);

  const handleSend = async () => {
    setSending(true);
    try {
      const res = await emailPaymentReceipt(payment, {
        emailTo: email,
        allPayments,
        groupByReference,
      });
      if (!res.ok) {
        toast({ title: "Could not send receipt", description: res.error || "Failed to send receipt", variant: "destructive" });
        return;
      }
      const recipients = Array.isArray(res.to) ? res.to.join(", ") : String(res.to || "");
      toast({
        title: "Receipt emailed",
        description: res.sandboxed
          ? `Sandbox mode — sent to bookkeeping inbox (${recipients}).`
          : `Sent to ${recipients}.`,
      });
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Could not send receipt", description: err.message || "Failed to send receipt", variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!sending) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Mail className="w-4 h-4" /> Email Receipt
          </DialogTitle>
          <DialogDescription>
            Send this payment receipt PDF to the recipient below.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <div className="space-y-1.5">
            <Label htmlFor="receipt-email" className="text-xs">Recipient email</Label>
            <Input
              id="receipt-email"
              type="email"
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
          </div>
          <div className="flex items-start gap-2 rounded-md bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-800">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              Note: while invoice delivery is in sandbox mode, this email will be
              redirected to the bookkeeping inbox.
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button
            onClick={handleSend}
            disabled={sending || !email.trim()}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Mail className="w-3.5 h-3.5 mr-1.5" />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
