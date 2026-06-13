import React, { useState, useEffect } from "react";
import {
  Drawer, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { reasonsForLane, STAGE_MAP } from "@/lib/assessmentPipeline";

// Bottom-sheet reason picker shown BEFORE a lead can move into a side lane
// (On Hold – Recheck or Closed – Lost). Big tap targets, one reason per row,
// plus an "Other" free-text box. Confirm is blocked until a reason is chosen
// (and, for "other", until the free-text box is filled).
export default function ReasonPickerSheet({ open, onOpenChange, laneKey, lead, onConfirm, isPending }) {
  const [code, setCode] = useState("");
  const [otherText, setOtherText] = useState("");

  useEffect(() => {
    if (open) {
      setCode("");
      setOtherText("");
    }
  }, [open, laneKey]);

  const reasons = reasonsForLane(laneKey);
  const lane = STAGE_MAP[laneKey];
  const needsText = code === "other";
  const canConfirm = !!code && (!needsText || otherText.trim().length > 0);

  const handleConfirm = () => {
    onConfirm({ reason_code: code, detail: needsText ? otherText.trim() : "" });
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[90vh]">
        <DrawerHeader>
          <DrawerTitle>Move to {lane?.label || "side lane"}</DrawerTitle>
          <DrawerDescription>
            {lead ? `${lead.first_name} ${lead.last_name} — choose a reason` : "Choose a reason"}
          </DrawerDescription>
        </DrawerHeader>

        <div className="px-4 pb-2 space-y-2 overflow-y-auto">
          {Object.entries(reasons).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setCode(key)}
              className={`w-full text-left rounded-lg border px-4 py-3 text-sm transition-colors ${
                code === key
                  ? "border-primary bg-primary/5 font-medium text-foreground"
                  : "border-border hover:bg-muted/50 text-foreground"
              }`}
            >
              {label}
            </button>
          ))}

          {needsText && (
            <Textarea
              value={otherText}
              onChange={(e) => setOtherText(e.target.value)}
              placeholder="Describe the reason…"
              className="mt-1 min-h-[80px] text-base"
              autoFocus
            />
          )}
        </div>

        <DrawerFooter>
          <Button
            size="lg"
            className="h-12 text-base"
            disabled={!canConfirm || isPending}
            onClick={handleConfirm}
          >
            {isPending ? "Saving…" : "Confirm move"}
          </Button>
          <Button size="lg" variant="outline" className="h-12 text-base" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
