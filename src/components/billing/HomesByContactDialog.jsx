// ─────────────────────────────────────────────────────────────────────────────
// "Homes by contact" — each care home once, the residents under it, and the
// payee service contact each one bills to. This is the list CEPS asked for
// ("the care homes we send checks for").
//
// DISPLAY AND EXPORT ONLY.
// ─────────────────────────────────────────────────────────────────────────────
import React from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Copy } from "lucide-react";
import { homesByContactText } from "@/lib/billingContactResidents";

export default function HomesByContactDialog({ open, onOpenChange, groups, showPast, onCopy }) {
  const residentCount = groups.reduce((n, g) => n + g.rows.length, 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Homes by contact</DialogTitle>
        </DialogHeader>

        <p className="text-xs text-muted-foreground">
          Payee service contacts only — {groups.length} home{groups.length === 1 ? "" : "s"},{" "}
          {residentCount} resident{residentCount === 1 ? "" : "s"}
          {showPast ? " (including discharged and deceased)" : " (active only)"}.
        </p>

        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">
            No payee service residents to list.
          </p>
        ) : (
          <div className="space-y-4">
            {groups.map(group => (
              <div key={group.home}>
                <p className="text-sm font-semibold">
                  {group.home}{" "}
                  <span className="font-normal text-muted-foreground">({group.rows.length})</span>
                </p>
                <ul className="mt-1 space-y-1">
                  {group.rows.map(r => (
                    <li
                      key={`${r.residentId}-${r.contactName}`}
                      className="text-xs flex flex-wrap items-baseline gap-x-2 pl-3"
                    >
                      <Link to={`/residents/${r.residentId}`} className="text-primary hover:underline font-medium">
                        {r.name}
                      </Link>
                      <span className="text-muted-foreground">{r.contactName}</span>
                      {!showPast ? null : (
                        <>
                          <span className="text-muted-foreground">·</span>
                          <span className="text-muted-foreground">{r.statusLabel}</span>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onCopy(homesByContactText(groups))}>
            <Copy className="w-3.5 h-3.5 mr-2" />Copy
          </Button>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
