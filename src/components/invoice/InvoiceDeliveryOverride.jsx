import React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertCircle } from "lucide-react";

/**
 * InvoiceDeliveryOverride
 * Allows manual override of delivery email on a per-invoice basis
 * Shows the resolved email (from PayerAlias or AccountingCustomer if not overridden)
 */
export default function InvoiceDeliveryOverride({ value, onChange, resolvedDefault, label = "Delivery Email Override" }) {
  return (
    <div className="space-y-2">
      <Label className="text-sm">{label}</Label>
      <Input
        type="email"
        placeholder={resolvedDefault || "No default email configured"}
        value={value || ""}
        onChange={e => onChange(e.target.value)}
        className="text-sm"
      />
      {resolvedDefault && !value && (
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <AlertCircle className="w-3 h-3" />
          Will use default: <strong>{resolvedDefault}</strong>
        </p>
      )}
      {value && value !== resolvedDefault && (
        <p className="text-xs text-blue-600 flex items-center gap-1">
          <AlertCircle className="w-3 h-3" />
          Override active: <strong>{value}</strong>
        </p>
      )}
    </div>
  );
}