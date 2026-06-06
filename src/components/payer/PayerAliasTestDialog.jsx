import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, AlertTriangle, XCircle, Upload, Bell, ZapOff } from "lucide-react";
import { resolvePayerAlias, BILLING_RULE_LABELS } from "@/lib/payerRules";

export default function PayerAliasTestDialog({ aliases, onClose }) {
  const [input, setInput] = useState("");
  const result = input.trim() ? resolvePayerAlias(input, aliases) : null;

  const confidence = result
    ? (result.alias?.toLowerCase() === input.trim().toLowerCase() ? "exact" : "fuzzy")
    : null;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Test Payer Lookup</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Enter payer name to look up</Label>
            <Input
              className="mt-1"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="e.g. Alta, Kaiser, MasterCare Recoup"
              autoFocus
            />
          </div>

          {result ? (
            <div className="border rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2">
                {confidence === "exact" ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <span className="font-semibold">{result.alias}</span>
                <Badge variant="outline" className={`text-xs ml-auto ${confidence === "exact" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                  {confidence} match
                </Badge>
              </div>

              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                <InfoRow label="Canonical" value={<span className="font-mono">{result.canonical}</span>} />
                <InfoRow label="Category" value={<span className="capitalize">{result.category}</span>} />
                <InfoRow label="Billing Type" value={BILLING_RULE_LABELS.billing_type[result.billing_type]} />
                <InfoRow label="Invoice Schedule" value={BILLING_RULE_LABELS.invoice_schedule[result.invoice_schedule]} />
                <InfoRow label="Direction" value={BILLING_RULE_LABELS.billing_period_direction[result.billing_period_direction]} />
                <InfoRow label="Calculation" value={BILLING_RULE_LABELS.billing_calculation_method[result.billing_calculation_method]} />
                <InfoRow label="Pause Logic" value={BILLING_RULE_LABELS.pause_logic_type[result.pause_logic_type]} />
                <InfoRow label="Payment Terms" value={result.payment_terms_days ? `Net ${result.payment_terms_days}` : "—"} />
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                {result.manual_only && (
                  <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700">
                    <ZapOff className="w-3 h-3 mr-1" />Manual Only
                  </Badge>
                )}
                {result.requires_manual_portal_upload && (
                  <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700">
                    <Upload className="w-3 h-3 mr-1" />Portal Upload Required
                  </Badge>
                )}
                {result.alert_bookkeeping_on_generation && (
                  <Badge variant="outline" className="text-xs bg-purple-50 text-purple-700">
                    <Bell className="w-3 h-3 mr-1" />Bookkeeping Alert
                  </Badge>
                )}
                {result.split_15_50_logic && (
                  <Badge variant="outline" className="text-xs bg-indigo-50 text-indigo-700">
                    Split 15/50 Rule
                  </Badge>
                )}
              </div>

              {result.notes && (
                <p className="text-xs text-muted-foreground border-t pt-2">{result.notes}</p>
              )}
            </div>
          ) : input.trim() ? (
            <div className="border rounded-lg p-4 flex items-center gap-2 text-sm text-red-600">
              <XCircle className="w-4 h-4 shrink-0" />
              No payer alias found for "{input}". Add it to the rules engine.
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InfoRow({ label, value }) {
  return (
    <div>
      <span className="text-muted-foreground">{label}: </span>
      <span className="font-medium text-foreground">{value || "—"}</span>
    </div>
  );
}