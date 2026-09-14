import React, { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// Entry point for a NEGOTIATED bed-lease rate — one where mc_portion/pp_portion
// are null because the split doesn't follow the standard 60/40 or 70/30 wrap
// formula (e.g. Laura Scott: $7,000 SSC + $500 resident on a $7,500/mo rate).
// The two figures entered here are printed on the cover sheet EXACTLY as
// entered — buildSbaCoverSheetModel never re-derives either one from a
// percentage or by subtraction, and it refuses to generate unless the two
// figures sum to the rate's stored monthly_payout.
export default function SbaSpecialRateOverrideDialog({ open, onOpenChange, monthlyPayout, onConfirm }) {
  const [sscRate, setSscRate] = useState("");
  const [residentPortion, setResidentPortion] = useState("");

  const sscNum = Number(sscRate);
  const residentNum = Number(residentPortion);
  const canSubmit =
    sscRate !== "" && residentPortion !== "" && Number.isFinite(sscNum) && Number.isFinite(residentNum);

  function handleConfirm() {
    if (!canSubmit) return;
    onConfirm({ newSscRate: sscNum, residentPortion: residentNum });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Negotiated Rate — Special-Rate Override</DialogTitle>
          <DialogDescription>
            This resident's rate has no standard MC/resident split on file, so it can't be generated with the
            60/40 or 70/30 wrap formula. Enter the New SSC Rate and Resident Contribution exactly as
            management approved them — the cover sheet prints these two numbers verbatim.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1">
            <Label htmlFor="sba-override-ssc">New SSC Rate</Label>
            <Input
              id="sba-override-ssc"
              type="number"
              step="0.01"
              min="0"
              value={sscRate}
              onChange={(e) => setSscRate(e.target.value)}
              placeholder="7000"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="sba-override-resident">Resident Contribution</Label>
            <Input
              id="sba-override-resident"
              type="number"
              step="0.01"
              min="0"
              value={residentPortion}
              onChange={(e) => setResidentPortion(e.target.value)}
              placeholder="500"
            />
          </div>
          {Number.isFinite(monthlyPayout) && (
            <p className="text-xs text-muted-foreground">
              These two figures must add up to this rate's approved monthly total: ${monthlyPayout.toLocaleString()}.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleConfirm} disabled={!canSubmit}>Generate with Override</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
