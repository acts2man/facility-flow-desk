import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Send, ChevronRight } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { formatCurrency } from "@/lib/financeUtils";
import { formatDateOnly } from "@/lib/timezone";

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);

// Reads the latest mastercare_report_dispatch row (read-only). When that row is
// in the 'ready' state, renders an amber "to-do" card linking to the MasterCare
// Outstanding Report, where the user reviews and sends. Sending flips the row to
// 'sent' and this card auto-clears on the next load. Renders nothing otherwise
// (no row, or status 'sent' / 'superseded'), so it is safe to drop on any
// dashboard. Not gated by role — visibility is driven purely by dispatch status.
export default function MasterCareReportReadyCard({ className = "" }) {
  const { data: dispatch = null } = useQuery({
    queryKey: ["mastercare-report-dispatch-latest"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("mastercare_report_dispatch")
        .select("*")
        .order("week_of", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      return Array.isArray(data) ? data[0] || null : null;
    },
    staleTime: 2 * 60 * 1000,
    // Table may not exist yet (pre-migration) — keep the card hidden quietly.
    retry: false,
  });

  if (!dispatch || dispatch.status !== "ready") return null;

  return (
    <Link to="/mastercare-outstanding" className={`block ${className}`}>
      <Card className="border bg-amber-50 border-amber-300 text-amber-800 hover:shadow transition-shadow">
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-white/60">
                <Send className="w-4 h-4 text-amber-700" />
              </div>
              <div>
                <p className="text-xs uppercase tracking-wider opacity-70">
                  MasterCare Report Ready to Send
                </p>
                <p className="text-lg font-bold">
                  {dispatch.week_of ? `Week of ${formatDateOnly(dispatch.week_of)}` : "Ready to send"}
                </p>
                <p className="text-xs mt-0.5">
                  {formatCurrency(num(dispatch.total_owing))} owing
                  {" · "}
                  {formatCurrency(num(dispatch.total_past_due))} past due
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 opacity-60" />
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}
