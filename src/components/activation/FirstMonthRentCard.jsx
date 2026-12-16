import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  FIRST_MONTH_PAID_METHODS, firstMonthAmountText, firstMonthMethodPatch,
} from "@/lib/firstMonthRent";

const NONE = "__none__";

/** Private-pay move-in: acknowledge the first month's rent; say how it was paid if it was. */
export default function FirstMonthRentCard({ draft, onDraftChange, showErrors }) {
  const amount = firstMonthAmountText(draft?.rate_amount);
  const method = draft?.first_month_paid_method || "";
  const missingAck = showErrors && !draft?.first_month_ack;
  return (
    <Card className={missingAck ? "border-destructive" : undefined}>
      <CardContent className="space-y-3 p-4">
        <div>
          <p className="text-sm font-semibold text-foreground">Collect the first month's rent</p>
          <p className="text-xs text-muted-foreground">
            Private pay: collect the full first month's rent before move-in{amount ? ` (${amount}, the monthly rate)` : " (equal to the full monthly rate)"}.
          </p>
        </div>
        <div className="flex items-start gap-3">
          <Checkbox
            id="first_month_ack"
            checked={!!draft?.first_month_ack}
            onCheckedChange={(v) => onDraftChange({ first_month_ack: v === true })}
          />
          <Label htmlFor="first_month_ack" className="cursor-pointer text-sm">
            I understand the first month's rent must be collected
          </Label>
        </div>
        {missingAck && <p className="text-xs text-destructive">Tick the box to go on.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">Already paid? How (optional)</Label>
            <Select
              value={method || NONE}
              onValueChange={(v) => onDraftChange(firstMonthMethodPatch(v === NONE ? "" : v))}
            >
              <SelectTrigger aria-label="How the first month was paid"><SelectValue /></SelectTrigger>
              <SelectContent>
                {FIRST_MONTH_PAID_METHODS.map((m) => (
                  <SelectItem key={m.value || NONE} value={m.value || NONE}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {method === "check" && (
            <div className="space-y-1">
              <Label htmlFor="first_month_check_number" className="text-xs">Check number (optional)</Label>
              <Input
                id="first_month_check_number"
                value={draft?.first_month_check_number || ""}
                onChange={(e) => onDraftChange({ first_month_check_number: e.target.value })}
              />
            </div>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="first_month_paid_note" className="text-xs">Note (optional)</Label>
          <Input
            id="first_month_paid_note"
            value={draft?.first_month_paid_note || ""}
            onChange={(e) => onDraftChange({ first_month_paid_note: e.target.value })}
            placeholder="e.g. paid at the tour, receipt given"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          This doesn't record a payment. If you fill in how it was paid, it's saved as a Billing note on the resident.
        </p>
      </CardContent>
    </Card>
  );
}
