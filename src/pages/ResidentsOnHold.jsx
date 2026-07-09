import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { AlertTriangle, Inbox, Loader2, FileWarning } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";

// Follow-up tier → label + pill styling. Ordered monitor → critical (increasing
// urgency). Kept as one config so the table cell and the legend never drift.
const TIER_CONFIG = {
  monitor: { label: "Monitor", className: "bg-gray-100 text-gray-700 border-gray-200" },
  follow_up: { label: "Follow Up", className: "bg-amber-100 text-amber-800 border-amber-200" },
  escalate: { label: "Escalate", className: "bg-orange-100 text-orange-800 border-orange-200" },
  critical: { label: "Critical", className: "bg-red-100 text-red-800 border-red-200" },
};
const TIER_ORDER = ["monitor", "follow_up", "escalate", "critical"];

function TierBadge({ tier }) {
  const cfg = TIER_CONFIG[tier] || { label: tier || "—", className: "" };
  return <Badge variant="outline" className={cfg.className}>{cfg.label}</Badge>;
}

// "Out since" — hold_start is a timestamptz; render the date + time in Pacific
// (the org's operating timezone) without the raw ISO string leaking through.
function formatOutSince(value) {
  if (!value) return "—";
  const raw = String(value);
  const ts = raw.endsWith("Z") || raw.includes("+") ? raw : `${raw}Z`;
  try {
    return new Date(ts).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return raw;
  }
}

// Duration as "Xd Yh". days_out is whole days out; the hour remainder comes from
// hours_out (total hours) minus the whole-day portion. Falls back to deriving
// days from hours_out if days_out is absent.
function formatDuration(row) {
  const totalHours = Number(row.hours_out) || 0;
  const days = Number.isFinite(Number(row.days_out)) ? Number(row.days_out) : Math.floor(totalHours / 24);
  const remHours = Math.max(0, Math.floor(totalHours - days * 24));
  return `${days}d ${remHours}h`;
}

export default function ResidentsOnHold() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setError(null);
      // Default sort: longest out first (hold_start ascending — the oldest
      // "out" time is the most stale hold).
      const { data, error: err } = await supabase
        .from("v_active_resident_holds")
        .select("*")
        .order("hold_start", { ascending: true });
      if (!active) return;
      if (err) {
        setError(err.message || "Failed to load active holds.");
        setRows([]);
      } else {
        setRows(Array.isArray(data) ? data : []);
      }
      setLoading(false);
    })();
    return () => { active = false; };
  }, []);

  const followUpCount = useMemo(
    () => rows.filter((r) => r.follow_up_tier && r.follow_up_tier !== "monitor").length,
    [rows]
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Residents on Hold"
        description="Read-only view of every active resident hold, longest out first."
      >
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="bg-gray-100 text-gray-700 border-gray-200">
            {rows.length} active {rows.length === 1 ? "hold" : "holds"}
          </Badge>
          <Badge
            variant="outline"
            className={followUpCount > 0
              ? "bg-amber-100 text-amber-800 border-amber-200"
              : "bg-gray-100 text-gray-700 border-gray-200"}
          >
            {followUpCount} need follow-up
          </Badge>
        </div>
      </PageHeader>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Follow-up tier:</span>
        {TIER_ORDER.map((tier) => (
          <span key={tier} className="flex items-center gap-1.5">
            <TierBadge tier={tier} />
          </span>
        ))}
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Loading active holds…
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
              <AlertTriangle className="w-10 h-10 mb-3 text-red-400" />
              <p className="font-medium text-foreground">Couldn't load active holds</p>
              <p className="text-sm mt-1 max-w-md">{error}</p>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
              <Inbox className="w-10 h-10 mb-3 opacity-40" />
              <p className="font-medium text-foreground">No residents on hold</p>
              <p className="text-sm mt-1">There are no active holds right now.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead>Facility</TableHead>
                  <TableHead>LLC</TableHead>
                  <TableHead>Payer</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Out Since</TableHead>
                  <TableHead>Duration</TableHead>
                  <TableHead>Follow-up</TableHead>
                  <TableHead>Pending Doc</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.hold_id}>
                    <TableCell className="font-medium">
                      {r.resident_id ? (
                        <Link to={`/residents/${r.resident_id}`} className="text-primary hover:underline">
                          {r.resident_name || "Unknown Resident"}
                        </Link>
                      ) : (
                        r.resident_name || "Unknown Resident"
                      )}
                    </TableCell>
                    <TableCell>{r.facility_name || "—"}</TableCell>
                    <TableCell>{r.llc_name || "—"}</TableCell>
                    <TableCell>
                      {r.payer_name || r.payer_alias_canonical || "—"}
                    </TableCell>
                    <TableCell className="max-w-[220px]">
                      <span className="block truncate" title={r.hold_reason || ""}>{r.hold_reason || "—"}</span>
                      {r.notes && (
                        <span className="block truncate text-xs text-muted-foreground" title={r.notes}>
                          {r.notes}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{formatOutSince(r.hold_start)}</TableCell>
                    <TableCell className="whitespace-nowrap font-medium">{formatDuration(r)}</TableCell>
                    <TableCell><TierBadge tier={r.follow_up_tier} /></TableCell>
                    <TableCell>
                      {r.discharge_pending_doc === true ? (
                        <Badge variant="outline" className="gap-1 bg-red-100 text-red-800 border-red-200">
                          <FileWarning className="w-3 h-3" /> Pending Doc
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
