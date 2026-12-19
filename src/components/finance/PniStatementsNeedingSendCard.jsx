import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { FileWarning, ChevronRight } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { formatCurrency } from "@/lib/financeUtils";
import { pniRowRecipientStatus } from "@/lib/pniRecipient";

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);
// Private-pay billing profile email only; no profile / no email / not an
// address all count as blocked.
const hasEmail = (r) => pniRowRecipientStatus(r).state === "ok";

// Billing Hub tile — reads get_pni_outstanding (read-only) and summarizes the
// residents whose PNI statement still needs to be sent. Amber, matching the
// MasterCare "ready to send" card. Clicking deep-links to the PNI Outstanding
// Report with the "Needs statement only" filter pre-applied (?needs=1). Renders
// nothing when there is nothing to send (or the RPC is unavailable pre-deploy).
export default function PniStatementsNeedingSendCard({ className = "" }) {
  const { data: rows = [] } = useQuery({
    queryKey: ["pni-outstanding", "needs-send-card"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_pni_outstanding");
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
    staleTime: 2 * 60 * 1000,
    // RPC may not exist yet (pre-deploy) — keep the card hidden quietly.
    retry: false,
  });

  const needsRows = rows.filter((r) => r.needs_statement);
  if (needsRows.length === 0) return null;

  const needsCount = needsRows.length;
  const needsOwed = needsRows.reduce((s, r) => s + num(r.owed), 0);
  const blockedCount = needsRows.filter((r) => !hasEmail(r)).length;

  return (
    <Link to="/reports/pni-outstanding?needs=1" className={`block ${className}`}>
      <Card className="border bg-amber-50 border-amber-300 text-amber-800 hover:shadow transition-shadow">
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-white/60">
                <FileWarning className="w-4 h-4 text-amber-700" />
              </div>
              <div>
                <p className="text-xs uppercase tracking-wider opacity-70">
                  PNI Statements Needing Send
                </p>
                <p className="text-lg font-bold">
                  {needsCount} {needsCount === 1 ? "resident" : "residents"} · {formatCurrency(needsOwed)} outstanding
                </p>
                {blockedCount > 0 && (
                  <p className="text-xs mt-0.5 font-medium text-red-600">
                    {blockedCount} blocked — no private-pay billing email
                  </p>
                )}
              </div>
            </div>
            <ChevronRight className="w-4 h-4 opacity-60" />
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}
