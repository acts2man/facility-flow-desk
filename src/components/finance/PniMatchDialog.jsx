import React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { describePniCandidate } from "@/lib/pniMatching";

/**
 * Shown at Expense Coding save time when an allocation row names a resident
 * and is coded to the "Reimbursable - Resident" (PNI) expense category.
 *
 * candidates: existing unlinked pni_transaction rows for this resident whose
 *   amount and date could match this bank transaction (see pniMatching.js).
 *
 * Three EXPLICIT actions only — never an automatic link:
 *   - Link      -> requires picking one candidate (auto-picked when there is
 *                  exactly one)
 *   - Create new -> opt-in creation of a brand-new pni_transaction row
 *   - Cancel     -> back out, allocation is saved with no PNI link at all
 *
 * onResolve receives { type: "link", pniTransactionId } | { type: "create" } | { type: "cancel" }
 */
export default function PniMatchDialog({ open, residentName, amount, candidates = [], onResolve, onOpenChange }) {
  const [selectedId, setSelectedId] = React.useState(candidates?.[0]?.id || null);

  React.useEffect(() => {
    setSelectedId(candidates?.[0]?.id || null);
  }, [candidates]);

  const hasCandidates = candidates.length > 0;
  const fmtAmt = "$" + Math.abs(Number(amount) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onResolve({ type: "cancel" }); onOpenChange?.(v); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>PNI purchase check</DialogTitle>
          <DialogDescription>
            This line codes {fmtAmt} to {residentName || "this resident"} under "Reimbursable - Resident" (PNI).
          </DialogDescription>
        </DialogHeader>

        {hasCandidates ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-700">
              {candidates.length === 1
                ? "Matches an existing PNI purchase:"
                : `Matches ${candidates.length} existing PNI purchases — pick one:`}
            </p>
            <RadioGroup value={selectedId || ""} onValueChange={setSelectedId}>
              {candidates.map((c) => (
                <div key={c.id} className="flex items-start gap-2 rounded-md border p-2">
                  <RadioGroupItem value={c.id} id={`pni-cand-${c.id}`} className="mt-0.5" />
                  <Label htmlFor={`pni-cand-${c.id}`} className="font-normal cursor-pointer text-sm">
                    {describePniCandidate(c)}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </div>
        ) : (
          <p className="text-sm text-slate-700">
            No existing PNI purchase matches this resident, amount, and date within 7 days. You can record this as a
            new PNI purchase now, or continue without one.
          </p>
        )}

        <DialogFooter className="flex-wrap gap-2">
          <Button type="button" variant="ghost" onClick={() => onResolve({ type: "cancel" })}>
            Cancel
          </Button>
          <Button type="button" variant="outline" onClick={() => onResolve({ type: "create" })}>
            Create new PNI purchase
          </Button>
          {hasCandidates && (
            <Button
              type="button"
              disabled={!selectedId}
              onClick={() => onResolve({ type: "link", pniTransactionId: selectedId })}
            >
              Link
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
