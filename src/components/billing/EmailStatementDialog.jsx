import React, { useState, useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { generateStatementPdf } from "@/lib/statementPdfGenerator";

export default function EmailStatementDialog({
  open,
  onOpenChange,
  resident,
  selectedPayer,
  dateRange,
  openingBalance,
  totalCharges,
  totalPayments,
  totalAdjustments,
  endingBalance,
  ledgerRows,
  billingProfiles = [],
}) {
  const { toast } = useToast();
  const [toEmail, setToEmail] = useState("");
  const [ccEmail, setCcEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");

  // Initialize form with data from primary billing profile
  useEffect(() => {
    if (open && resident?.id) {
      const primaryProfile = billingProfiles.find(p => p.status === "active" && p.is_primary) ||
        billingProfiles.find(p => p.status === "active");

      if (primaryProfile?.payer_email) {
        setToEmail(primaryProfile.payer_email);
      } else {
        setToEmail("");
      }

      const payerLabel = selectedPayer?.label || "All Payers";
      const periodLabel = dateRange.mode === "all"
        ? "All Dates"
        : dateRange.mode === "this_month"
        ? "This Month"
        : dateRange.mode === "last_month"
        ? "Last Month"
        : `${dateRange.startDate} to ${dateRange.endDate || "Present"}`;

      setSubject(
        `Statement for ${resident.first_name} ${resident.last_name} - ${payerLabel} (${periodLabel})`
      );

      setMessage(`Dear Recipient,

Please find attached the statement for the period indicated above.

Resident: ${resident.first_name} ${resident.last_name}
Payer: ${payerLabel}
Period: ${periodLabel}

If you have any questions regarding this statement, please contact us.

Best regards,
Billing Department`);

      setCcEmail("");
    }
  }, [open, resident, billingProfiles, selectedPayer, dateRange]);

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!toEmail) {
        throw new Error("Recipient email is required");
      }

      // Generate PDF
      const pdf = generateStatementPdf({
        resident,
        selectedPayer,
        dateRange,
        openingBalance,
        totalCharges,
        totalPayments,
        totalAdjustments,
        endingBalance,
        ledgerRows,
        facilityName: "Care Facility",
      });

      const pdfBlob = pdf.output("blob");
      const pdfBase64 = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result.split(",")[1]);
        reader.readAsDataURL(pdfBlob);
      });

      // Call backend function to send email
      const response = await base44.functions.invoke("emailStatement", {
        resident_id: resident.id,
        to_email: toEmail,
        cc_email: ccEmail || null,
        subject,
        body: message,
        pdf_base64: pdfBase64,
        payer_label: selectedPayer?.label || "All Payers",
        date_range: dateRange.mode === "all" ? "All Dates" : `${dateRange.startDate || "Start"} to ${dateRange.endDate || "End"}`,
      });

      return response.data;
    },
    onSuccess: () => {
      toast({ title: "Statement emailed successfully" });
      onOpenChange(false);
    },
    onError: (err) => {
      toast({
        title: "Error sending statement",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Email Statement</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label>To *</Label>
            <Input
              type="email"
              value={toEmail}
              onChange={(e) => setToEmail(e.target.value)}
              placeholder="recipient@payer.com"
              className="mt-1"
            />
          </div>

          <div>
            <Label>CC (optional)</Label>
            <Input
              type="email"
              value={ccEmail}
              onChange={(e) => setCcEmail(e.target.value)}
              placeholder="optional@email.com"
              className="mt-1"
            />
          </div>

          <div>
            <Label>Subject</Label>
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="mt-1"
            />
          </div>

          <div>
            <Label>Message</Label>
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="mt-1 min-h-[120px]"
            />
          </div>

          <div className="text-xs text-muted-foreground bg-blue-50 border border-blue-200 rounded p-2">
            ✓ PDF statement will be attached automatically
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => sendMutation.mutate()}
            disabled={!toEmail || sendMutation.isPending}
          >
            {sendMutation.isPending ? "Sending..." : "Send Statement"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}