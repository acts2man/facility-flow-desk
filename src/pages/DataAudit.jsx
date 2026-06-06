import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { ShieldCheck, AlertTriangle, AlertCircle, Info, RefreshCw, CheckCircle2, ClipboardList } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { format } from "date-fns";

const SEVERITY_CONFIG = {
  critical: { icon: AlertCircle, color: "text-red-600",    bg: "bg-red-50 border-red-200",    badge: "bg-red-100 text-red-700" },
  warning:  { icon: AlertTriangle, color: "text-amber-600", bg: "bg-amber-50 border-amber-200", badge: "bg-amber-100 text-amber-700" },
  info:     { icon: Info,          color: "text-blue-600",  bg: "bg-blue-50 border-blue-200",   badge: "bg-blue-100 text-blue-700" },
};

const ISSUE_TYPE_LABELS = {
  // Placement / Assignment integrity
  DUPLICATE_RESIDENTS:                     "Duplicate Residents",
  MULTIPLE_ACTIVE_ASSIGNMENTS_RESIDENT:    "Multiple Active Assignments (Resident)",
  MULTIPLE_ACTIVE_ASSIGNMENTS_BED:         "Multiple Active Assignments (Bed)",
  ORPHAN_ASSIGNMENT_RESIDENT:              "Orphaned Assignment — Missing Resident",
  ORPHAN_ASSIGNMENT_BED:                   "Orphaned Assignment — Missing Bed",
  BED_STATUS_MISMATCH:                     "Bed Status Mismatch",
  ORPHAN_BED:                              "Orphaned Bed — Missing Room",
  ORPHAN_ROOM:                             "Orphaned Room — Missing Facility",
  MISSING_BILLING_PROFILE:                 "Missing Billing Profile",
  ASSESSMENT_WORKFLOW_GAP:                 "Assessment Workflow Gap",
  STATUS_MISMATCH_PLACED_NO_ASSIGNMENT:    "Status Mismatch — Placed with No Assignment",
  ACTIVE_ASSIGNMENT_TERMINAL_RESIDENT:     "Active Assignment for Discharged/Deceased Resident",
  // Denormalized field sync
  RESIDENT_FACILITY_SYNC_MISMATCH:         "Resident Facility ID Out-of-Sync",
  RESIDENT_LLC_SYNC_MISMATCH:              "Resident LLC ID Out-of-Sync",
  STALE_FACILITY_ON_DISCHARGED_RESIDENT:   "Stale Facility Reference on Discharged Resident",
  // Finance / LLC integrity
  ORPHAN_BILLING_PROFILE:                  "Orphaned Billing Profile — Missing Resident",
  BANK_ACCOUNT_INVALID_LLC:               "Bank Account References Invalid LLC",
  BANK_TRANSACTIONS_INVALID_LLC:          "Bank Transactions Reference Invalid LLC",
  INVOICES_INVALID_LLC:                   "Invoices Reference Invalid LLC",
  ORPHAN_COLLECTION_CASE:                  "Orphaned Collection Case — Missing Resident",
};

function IssueCard({ issue }) {
  const cfg = SEVERITY_CONFIG[issue.severity] || SEVERITY_CONFIG.info;
  const Icon = cfg.icon;
  return (
    <div className={`border rounded-lg p-4 ${cfg.bg}`}>
      <div className="flex items-start gap-3">
        <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${cfg.color}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="text-sm font-semibold text-foreground">
              {ISSUE_TYPE_LABELS[issue.type] || issue.type}
            </span>
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${cfg.badge}`}>
              {issue.severity}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">{issue.description}</p>
          {issue.recommendedFix && (
            <p className="text-xs text-foreground/70 mt-1.5 italic">Fix: {issue.recommendedFix}</p>
          )}
          {issue.affectedIds?.length > 0 && (
            <p className="text-xs text-muted-foreground mt-1">
              Affected IDs: <code className="font-mono text-xs">{issue.affectedIds.join(", ")}</code>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export default function DataAudit() {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("all");

  async function runAudit() {
    setLoading(true);
    setError(null);
    setResult(null);
    const res = await base44.functions.invoke("consistencyAudit", {});
    setLoading(false);
    if (res.data?.summary) {
      setResult(res.data);
    } else {
      setError(res.data?.error || "Audit failed — check function logs.");
    }
  }

  const filteredIssues = result?.issues?.filter(i => filter === "all" || i.severity === filter) || [];

  return (
    <div>
      <PageHeader
        title="Data Consistency Audit"
        description="Scan for architectural drift, duplicate logic, stale statuses, and broken sync between modules."
      />

      <div className="flex items-center gap-3 mb-6">
        <Button onClick={runAudit} disabled={loading} className="gap-2">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          {loading ? "Running Audit…" : "Run Audit Now"}
        </Button>
        {result && (
          <p className="text-xs text-muted-foreground">
            Last run: {format(new Date(result.summary.ran_at), "MMM d, yyyy 'at' h:mm a")} by {result.summary.ran_by}
          </p>
        )}
      </div>

      {error && (
        <Card className="mb-6 border-red-200 bg-red-50">
          <CardContent className="p-4 flex gap-2 items-center text-red-700 text-sm">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </CardContent>
        </Card>
      )}

      {result && (
        <>
          {/* Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
            <Card>
              <CardContent className="p-4 text-center">
                <p className="text-2xl font-bold text-foreground">{result.summary.total}</p>
                <p className="text-xs text-muted-foreground mt-1">Total Issues</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 text-center">
                <p className="text-2xl font-bold text-red-600">{result.summary.critical}</p>
                <p className="text-xs text-muted-foreground mt-1">Critical</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 text-center">
                <p className="text-2xl font-bold text-amber-600">{result.summary.warning}</p>
                <p className="text-xs text-muted-foreground mt-1">Warnings</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 text-center">
                {result.summary.clean
                  ? <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto" />
                  : <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />
                }
                <p className="text-xs text-muted-foreground mt-1">{result.summary.clean ? "All Clear" : "Issues Found"}</p>
              </CardContent>
            </Card>
          </div>

          {result.summary.clean ? (
            <Card>
              <CardContent className="py-12 text-center">
                <ShieldCheck className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
                <p className="text-base font-semibold text-foreground">No issues detected</p>
                <p className="text-sm text-muted-foreground mt-1">All modules are aligned to their source of truth.</p>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Filter bar */}
              <div className="flex gap-2 mb-4">
                {["all", "critical", "warning", "info"].map(f => (
                  <button
                    key={f}
                    onClick={() => setFilter(f)}
                    className={`text-xs px-3 py-1.5 rounded-full border capitalize transition-colors ${
                      filter === f
                        ? "bg-primary text-primary-foreground border-primary"
                        : "border-border text-muted-foreground hover:border-primary"
                    }`}
                  >
                    {f === "all" ? `All (${result.issues.length})` : `${f} (${result.summary[f] || 0})`}
                  </button>
                ))}
              </div>

              <div className="space-y-3">
                {filteredIssues.map((issue, i) => (
                  <IssueCard key={i} issue={issue} />
                ))}
              </div>
            </>
          )}
        </>
      )}

      {!result && !loading && !error && (
        <Card>
          <CardContent className="py-16 text-center">
            <ClipboardList className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">Click "Run Audit Now" to scan the database for consistency issues.</p>
            <p className="text-xs text-muted-foreground mt-2">18 checks: duplicates · assignment conflicts · bed mismatches · billing gaps · assessment workflow · terminal assignments · LLC/finance integrity · stale denormalized fields</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}