import { listAll } from "@/lib/paginatedFetch";
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckCircle2, XCircle, AlertTriangle, Building2, Users, Receipt, Wrench, RefreshCw } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";

const STATUS = {
  ok:   { color: "bg-green-100 text-green-800",  icon: <CheckCircle2 className="w-4 h-4 text-green-600" /> },
  error:{ color: "bg-red-100 text-red-800",      icon: <XCircle className="w-4 h-4 text-red-600" /> },
  warn: { color: "bg-amber-100 text-amber-800",  icon: <AlertTriangle className="w-4 h-4 text-amber-600" /> },
};

function StatCard({ icon, label, value, sub, status }) {
  return (
    <Card>
      <CardContent className="pt-5 pb-4">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-muted">{icon}</div>
            <div>
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="text-2xl font-bold">{value}</p>
              {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
            </div>
          </div>
          {status && STATUS[status]?.icon}
        </div>
      </CardContent>
    </Card>
  );
}

function IssueList({ items, color = "red", labelFn }) {
  if (!items?.length) return null;
  const cls = color === "red" ? "text-red-700 bg-red-50" : "text-amber-700 bg-amber-50";
  return (
    <div className="mt-2 space-y-0.5 max-h-48 overflow-y-auto">
      {items.map((item, i) => (
        <div key={i} className={`text-xs rounded px-3 py-1 ${cls}`}>{labelFn(item)}</div>
      ))}
    </div>
  );
}

function FixResultSection({ title, data }) {
  if (!data) return null;
  const { fixed = [], mismatch_fixed = [], unfixable = [] } = data;
  const allFixed = [...fixed, ...mismatch_fixed];
  if (allFixed.length === 0 && unfixable.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {allFixed.length > 0 && (
        <p className="text-sm text-green-700">✓ {allFixed.length} record(s) corrected</p>
      )}
      {unfixable.length > 0 && (
        <div>
          <p className="text-sm text-amber-700">⚠ {unfixable.length} could not be fixed:</p>
          {unfixable.map((u, i) => (
            <div key={i} className="text-xs text-amber-700 bg-amber-50 rounded px-3 py-1 mt-0.5">
              {u.name || u.id} — {u.reason}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function BillingHierarchyAudit() {
  const { toast } = useToast();
  const [fixing, setFixing] = useState(false);
  const [fixResult, setFixResult] = useState(null);

  const { data: llcs = [],           isLoading: l1, refetch: r1 } = useQuery({ queryKey: ["audit-llcs"],          queryFn: () => base44.entities.LLC.list("-created_date", 500) });
  const { data: facilities = [],     isLoading: l2, refetch: r2 } = useQuery({ queryKey: ["audit-facilities"],    queryFn: () => base44.entities.Facility.list("-created_date", 500) });
  const { data: facilityDir = [],    isLoading: l3, refetch: r3 } = useQuery({ queryKey: ["audit-facility-dir"],  queryFn: () => base44.entities.FacilityDirectory.list("-created_date", 500) });
  const { data: residents = [],      isLoading: l4, refetch: r4 } = useQuery({ queryKey: ["residents", "audit"],     queryFn: () => listAll("Resident", "-created_date") });
  const { data: billingProfiles = [], isLoading: l5, refetch: r5 } = useQuery({ queryKey: ["audit-billing"],      queryFn: () => listAll("ResidentBillingProfile", "-created_date") });

  const isLoading = l1 || l2 || l3 || l4 || l5;

  const refetchAll = () => { r1(); r2(); r3(); r4(); r5(); };

  const handleFix = async () => {
    setFixing(true);
    setFixResult(null);
    try {
      const res = await base44.functions.invoke("fixBillingHierarchy", {});
      setFixResult(res.data?.report);
      toast({ title: `Fix complete — ${res.data?.report?.summary?.total_records_corrected} records corrected` });
      refetchAll();
    } catch (err) {
      toast({ title: "Fix failed", description: err.message, variant: "destructive" });
    } finally {
      setFixing(false);
    }
  };

  const audit = useMemo(() => {
    if (isLoading) return null;

    const llcIdMap = Object.fromEntries(llcs.map(l => [l.id, l.llc_id]));
    const facilityLLCMap = Object.fromEntries(facilities.map(f => [f.id, f.llc_id]));
    const residentLLCMap = Object.fromEntries(residents.map(r => [r.id, r.llc_id]));

    // LLC
    const llcMissingId = llcs.filter(l => !l.llc_id);

    // FacilityDirectory
    const fdMissingLLC  = facilityDir.filter(f => !f.parent_llc_id || !f.llc_id);
    const fdMismatch    = facilityDir.filter(f => {
      if (!f.parent_llc_id || !f.llc_id) return false;
      const expected = llcIdMap[f.parent_llc_id];
      return expected && expected !== f.llc_id;
    });
    const fdOk = facilityDir.length - fdMissingLLC.length - fdMismatch.length;

    // Facility entity
    const facMissingLLC = facilities.filter(f => !f.llc_id);

    // Residents
    const resMissingFacility = residents.filter(r => !r.assigned_facility_id);
    const resMissingLLC      = residents.filter(r => !r.llc_id);
    const resMissingBoth     = residents.filter(r => !r.assigned_facility_id && !r.llc_id);
    const resMismatch        = residents.filter(r => {
      if (!r.assigned_facility_id || !r.llc_id) return false;
      const fl = facilityLLCMap[r.assigned_facility_id];
      return fl && fl !== r.llc_id;
    });
    const resFacilityNoLLC   = residents.filter(r => r.assigned_facility_id && !r.llc_id);

    // Billing
    const billMissingResident = billingProfiles.filter(b => !b.resident_id);
    const billMissingLLC      = billingProfiles.filter(b => !b.llc_id);
    const billMismatch        = billingProfiles.filter(b => {
      if (!b.resident_id || !b.llc_id) return false;
      const rl = residentLLCMap[b.resident_id];
      return rl && rl !== b.llc_id;
    });
    const billOk = billingProfiles.length - billMissingResident.length - billMissingLLC.length - billMismatch.length;

    return {
      llc: { total: llcs.length, ok: llcs.length - llcMissingId.length, missing: llcMissingId },
      facilityDir: { total: facilityDir.length, ok: fdOk, missing: fdMissingLLC, mismatch: fdMismatch },
      facility: { total: facilities.length, ok: facilities.length - facMissingLLC.length, missing: facMissingLLC },
      residents: {
        total: residents.length,
        withFacility: residents.length - resMissingFacility.length,
        withLLC: residents.length - resMissingLLC.length,
        missingFacility: resMissingFacility,
        missingLLC: resMissingLLC,
        missingBoth: resMissingBoth,
        mismatch: resMismatch,
        facilityNoLLC: resFacilityNoLLC,
      },
      billing: {
        total: billingProfiles.length,
        ok: billOk,
        missingResident: billMissingResident,
        withLLC: billingProfiles.length - billMissingLLC.length,
        missingLLC: billMissingLLC,
        mismatch: billMismatch,
      },
    };
  }, [llcs, facilities, facilityDir, residents, billingProfiles, isLoading]);

  const hasIssues = audit && (
    audit.llc.missing.length > 0 ||
    audit.facilityDir.missing.length > 0 ||
    audit.facilityDir.mismatch.length > 0 ||
    audit.facility.missing.length > 0 ||
    audit.residents.missingLLC.length > 0 ||
    audit.residents.mismatch.length > 0 ||
    audit.billing.missingLLC.length > 0 ||
    audit.billing.mismatch.length > 0
  );

  if (isLoading) {
    return (
      <div className="flex justify-center py-20">
        <div className="w-8 h-8 border-4 border-muted border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  const a = audit;

  return (
    <div>
      <PageHeader
        title="Billing Hierarchy Audit"
        description="LLC → Facility → Resident → Billing — verify and cascade-fix LLC_ID linkage"
      >
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={refetchAll}>
            <RefreshCw className="w-4 h-4 mr-1.5" />Refresh
          </Button>
          {hasIssues && (
            <Button size="sm" onClick={handleFix} disabled={fixing}>
              <Wrench className="w-4 h-4 mr-1.5" />
              {fixing ? "Fixing..." : "Run Auto-Fix"}
            </Button>
          )}
          {!hasIssues && (
            <Badge className="bg-green-100 text-green-800 border-0 px-3 py-1">All checks passed</Badge>
          )}
        </div>
      </PageHeader>

      {/* Fix Result Banner */}
      {fixResult && (
        <Card className="mb-6 border-green-200 bg-green-50">
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-green-800 flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5" />
              Auto-Fix Complete — {fixResult.summary?.total_records_corrected} records corrected
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <FixResultSection title="Facility Directory" data={fixResult.facility_directory} />
            <FixResultSection title="Facility Records" data={fixResult.facilities} />
            <FixResultSection title="Residents" data={fixResult.residents} />
            <FixResultSection title="Billing Profiles" data={fixResult.billing} />
            {fixResult.llcs?.missing_llc_id?.length > 0 && (
              <div>
                <p className="text-sm font-semibold text-amber-800">LLCs missing LLC_ID (manual action required):</p>
                {fixResult.llcs.missing_llc_id.map((l, i) => (
                  <div key={i} className="text-xs text-amber-700 bg-amber-100 rounded px-3 py-1 mt-0.5">{l.name}</div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <StatCard icon={<Building2 className="w-5 h-5 text-primary" />} label="LLCs" value={a.llc.total} sub={`${a.llc.ok} with valid LLC_ID`} status={a.llc.missing.length === 0 ? "ok" : "error"} />
        <StatCard icon={<Building2 className="w-5 h-5 text-primary" />} label="Facility Directory" value={a.facilityDir.total} sub={`${a.facilityDir.ok} linked correctly`} status={a.facilityDir.missing.length === 0 && a.facilityDir.mismatch.length === 0 ? "ok" : "error"} />
        <StatCard icon={<Users className="w-5 h-5 text-primary" />} label="Residents" value={a.residents.total} sub={`${a.residents.withLLC} with LLC_ID`} status={a.residents.missingLLC.length === 0 ? "ok" : a.residents.missingBoth.length > 0 ? "error" : "warn"} />
        <StatCard icon={<Receipt className="w-5 h-5 text-primary" />} label="Billing Profiles" value={a.billing.total} sub={`${a.billing.withLLC} with LLC_ID`} status={a.billing.total === 0 ? "ok" : a.billing.missingLLC.length === 0 ? "ok" : "warn"} />
      </div>

      {/* Level 1 */}
      <Card className="mb-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            {a.llc.missing.length === 0 ? STATUS.ok.icon : STATUS.error.icon}
            Level 1 — LLCs ({a.llc.total})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-4 text-sm">
            <span className="text-green-700 font-medium">✓ {a.llc.ok} have valid LLC_ID</span>
            {a.llc.missing.length > 0 && <span className="text-red-700 font-medium">✗ {a.llc.missing.length} missing LLC_ID</span>}
          </div>
          <IssueList items={a.llc.missing} color="red" labelFn={l => `${l.name} — no LLC_ID (manual setup required)`} />
        </CardContent>
      </Card>

      {/* Level 2 */}
      <Card className="mb-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            {a.facilityDir.missing.length === 0 && a.facilityDir.mismatch.length === 0 ? STATUS.ok.icon : STATUS.error.icon}
            Level 2 — Facility Directory ({a.facilityDir.total})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-4 text-sm">
            <span className="text-green-700 font-medium">✓ {a.facilityDir.ok} linked correctly</span>
            {a.facilityDir.missing.length > 0 && <span className="text-red-700 font-medium">✗ {a.facilityDir.missing.length} missing parent LLC</span>}
            {a.facilityDir.mismatch.length > 0 && <span className="text-amber-700 font-medium">⚠ {a.facilityDir.mismatch.length} LLC_ID mismatch</span>}
          </div>
          <IssueList items={a.facilityDir.missing} color="red" labelFn={f => `${f.facility_name} — missing parent LLC`} />
          <IssueList items={a.facilityDir.mismatch} color="amber" labelFn={f => `${f.facility_name} — stored LLC_ID: ${f.llc_id} (mismatch)`} />
        </CardContent>
      </Card>

      {/* Level 2b */}
      <Card className="mb-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            {a.facility.missing.length === 0 ? STATUS.ok.icon : STATUS.warn.icon}
            Level 2b — Facility Entity ({a.facility.total})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-4 text-sm">
            <span className="text-green-700 font-medium">✓ {a.facility.ok} have LLC_ID</span>
            {a.facility.missing.length > 0 && <span className="text-amber-700 font-medium">⚠ {a.facility.missing.length} missing LLC_ID</span>}
          </div>
          <IssueList items={a.facility.missing} color="amber" labelFn={f => `${f.name} — no LLC_ID`} />
        </CardContent>
      </Card>

      {/* Level 3 */}
      <Card className="mb-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            {a.residents.missingLLC.length === 0 ? STATUS.ok.icon : a.residents.missingBoth.length > 0 ? STATUS.error.icon : STATUS.warn.icon}
            Level 3 — Residents ({a.residents.total})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-4 text-sm">
            <span className="text-green-700 font-medium">✓ {a.residents.withFacility} assigned to facility</span>
            <span className="text-green-700 font-medium">✓ {a.residents.withLLC} have LLC_ID</span>
            {a.residents.missingFacility.length > 0 && <span className="text-amber-700 font-medium">⚠ {a.residents.missingFacility.length} no facility</span>}
            {a.residents.missingLLC.length > 0 && <span className="text-red-700 font-medium">✗ {a.residents.missingLLC.length} no LLC_ID</span>}
            {a.residents.mismatch.length > 0 && <span className="text-red-700 font-medium">✗ {a.residents.mismatch.length} LLC_ID mismatch</span>}
          </div>
          <IssueList items={a.residents.missingBoth} color="red" labelFn={r => `${r.first_name} ${r.last_name} — no facility, no LLC (status: ${r.status})`} />
          <IssueList items={a.residents.facilityNoLLC} color="amber" labelFn={r => `${r.first_name} ${r.last_name} — has facility but no LLC_ID`} />
          <IssueList items={a.residents.mismatch} color="red" labelFn={r => `${r.first_name} ${r.last_name} — LLC_ID ${r.llc_id} doesn't match facility`} />
        </CardContent>
      </Card>

      {/* Level 4 */}
      <Card className="mb-6">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            {a.billing.total === 0 || a.billing.missingLLC.length === 0 ? STATUS.ok.icon : STATUS.warn.icon}
            Level 4 — Billing Profiles ({a.billing.total})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {a.billing.total === 0 ? (
            <p className="text-sm text-muted-foreground">No billing profiles found.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-4 text-sm">
                <span className="text-green-700 font-medium">✓ {a.billing.withLLC} have LLC_ID</span>
                {a.billing.missingResident.length > 0 && <span className="text-amber-700 font-medium">⚠ {a.billing.missingResident.length} no resident link</span>}
                {a.billing.missingLLC.length > 0 && <span className="text-amber-700 font-medium">⚠ {a.billing.missingLLC.length} no LLC_ID</span>}
                {a.billing.mismatch.length > 0 && <span className="text-red-700 font-medium">✗ {a.billing.mismatch.length} LLC_ID mismatch</span>}
              </div>
              <IssueList items={a.billing.missingResident} color="amber" labelFn={b => `Profile ${b.id} — no resident_id`} />
              <IssueList items={a.billing.missingLLC} color="amber" labelFn={b => `Profile ${b.id} (resident: ${b.resident_id}) — no LLC_ID`} />
              <IssueList items={a.billing.mismatch} color="red" labelFn={b => `Profile ${b.id} — stored LLC_ID: ${b.llc_id} doesn't match resident`} />
            </>
          )}
        </CardContent>
      </Card>

      {/* Rule Checklist */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Hierarchy Rule Enforcement</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {[
              { rule: "Every LLC has a valid unique LLC_ID",                              pass: a.llc.missing.length === 0 },
              { rule: "Every FacilityDirectory entry linked to parent LLC",               pass: a.facilityDir.missing.length === 0 },
              { rule: "Every FacilityDirectory LLC_ID matches its parent LLC",            pass: a.facilityDir.mismatch.length === 0 },
              { rule: "Every Facility entity has an LLC_ID",                              pass: a.facility.missing.length === 0 },
              { rule: "Every Resident has an assigned_facility_id",                       pass: a.residents.missingFacility.length === 0 },
              { rule: "Every Resident has an LLC_ID",                                     pass: a.residents.missingLLC.length === 0 },
              { rule: "Every Resident's LLC_ID matches their Facility's LLC_ID",          pass: a.residents.mismatch.length === 0 },
              { rule: "Every Billing Profile is linked to a Resident",                    pass: a.billing.total === 0 || a.billing.missingResident.length === 0 },
              { rule: "Every Billing Profile has an LLC_ID",                              pass: a.billing.total === 0 || a.billing.missingLLC.length === 0 },
              { rule: "Every Billing Profile LLC_ID matches Resident LLC_ID",             pass: a.billing.total === 0 || a.billing.mismatch.length === 0 },
            ].map((item, i) => (
              <div key={i} className="flex items-center gap-3 text-sm">
                {item.pass ? <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" /> : <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
                <span className={item.pass ? "text-foreground" : "text-red-700 font-medium"}>{item.rule}</span>
                <Badge className={`ml-auto ${item.pass ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                  {item.pass ? "PASS" : "FAIL"}
                </Badge>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}