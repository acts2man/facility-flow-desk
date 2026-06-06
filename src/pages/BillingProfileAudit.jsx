import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, RefreshCw, ChevronDown, ChevronRight, Search } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import { payTermsStringFromDays } from "@/lib/billingProfileDefaults";
import { rateTypeForAlias } from "@/lib/payerCanonical";

const PAYER_TYPE_OPTIONS = [
  { value: "MasterCare_Long_Term", label: "MasterCare Long-Term" },
  { value: "MasterCare_Recoup",    label: "MasterCare Recoup" },
  { value: "MediCal",              label: "Medi-Cal" },
  { value: "Kaiser",               label: "Kaiser" },
  { value: "CalAIM",               label: "CalAIM" },
  { value: "CalPERS",              label: "CalPERS" },
  { value: "ILS",                  label: "ILS" },
  { value: "SSI",                  label: "SSI" },
  { value: "SSA",                  label: "SSA" },
  { value: "PrivatePay",           label: "Private Pay" },
  { value: "Other",                label: "Other" },
];

const PAYER_TYPE_LABEL = Object.fromEntries(PAYER_TYPE_OPTIONS.map(o => [o.value, o.label]));

const PAYER_TYPE_TO_CANONICAL = {
  MasterCare_Long_Term: "mastercare_long_term",
  MasterCare_Recoup:    "mastercare_recoup",
  MediCal:              "medi_cal",
  Kaiser:               "kaiser",
  CalAIM:               "calaim",
  CalPERS:              "calpers",
  ILS:                  "ils",
  SSI:                  "ssi",
  SSA:                  "ssa",
  PrivatePay:           "private_pay",
};

// Legacy / bad values that need remediation
const LEGACY_PAYER_MAP = {
  private: "PrivatePay",
  insurance: "Other",
  agency: "Other",
  other: "Other",
  MasterCare_NFT: "MasterCare_Long_Term",
};

const VALID_PAYER_TYPES = new Set(PAYER_TYPE_OPTIONS.map(o => o.value));

function isProblematic(profile) {
  const pt = profile.payer_type;
  if (!pt) return { bad: true, reason: "Missing payer type" };
  if (LEGACY_PAYER_MAP[pt]) return { bad: true, reason: `Legacy value "${pt}" → should be "${LEGACY_PAYER_MAP[pt]}"` };
  if (!VALID_PAYER_TYPES.has(pt)) return { bad: true, reason: `Unknown payer type: "${pt}"` };
  if (pt === "Other") return { bad: true, reason: 'Generic "Other" — needs a specific payer type' };
  if (!profile.payer_name) return { bad: true, reason: "Missing payer name" };
  return { bad: false };
}

function findAlias(payerType, aliases) {
  if (!payerType || !aliases?.length) return null;
  const canonical = PAYER_TYPE_TO_CANONICAL[payerType];
  if (canonical) return aliases.find(a => a.canonical?.toLowerCase() === canonical) || null;
  return null;
}

export default function BillingProfileAudit() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [fixingId, setFixingId] = useState(null);
  const [fixValues, setFixValues] = useState({});
  const [showGood, setShowGood] = useState(false);
  const [fixing, setFixing] = useState(false);

  const { data: profiles = [], isLoading: loadingProfiles } = useQuery({
    queryKey: ["all-billing-profiles-audit"],
    queryFn: () => base44.entities.BillingProfile.list(),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: aliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
  });

  const residentMap = useMemo(() => {
    const m = {};
    residents.forEach(r => { m[r.id] = r; });
    return m;
  }, [residents]);

  const { problematic, good } = useMemo(() => {
    const prob = [];
    const good = [];
    profiles.forEach(p => {
      const { bad, reason } = isProblematic(p);
      const resident = residentMap[p.resident_id];
      const entry = { ...p, _reason: reason, _resident: resident };
      if (bad) prob.push(entry);
      else good.push(entry);
    });
    return { problematic: prob, good };
  }, [profiles, residentMap]);

  const filtered = useMemo(() => {
    if (!search) return problematic;
    const q = search.toLowerCase();
    return problematic.filter(p =>
      p.payer_name?.toLowerCase().includes(q) ||
      p.payer_type?.toLowerCase().includes(q) ||
      p._resident?.first_name?.toLowerCase().includes(q) ||
      p._resident?.last_name?.toLowerCase().includes(q)
    );
  }, [problematic, search]);

  const fixMutation = useMutation({
    mutationFn: async ({ profileId, payer_type, aliases }) => {
      const canonical = PAYER_TYPE_TO_CANONICAL[payer_type];
      const alias = aliases.find(a => a.canonical?.toLowerCase() === canonical);
      const payer_name = alias?.alias || PAYER_TYPE_LABEL[payer_type] || payer_type;
      const updates = { payer_type, payer_name };
      if (alias) {
        if (alias.payment_terms_days != null) {
          const derivedTerms = payTermsStringFromDays(alias.payment_terms_days);
          if (derivedTerms) updates.pay_terms = derivedTerms;
        }
        // Canonical-aware: stamps "monthly" for MC LT (was flipping it to "daily"
        // and 31x-overbilling). Running the fixer now CORRECTS mis-stamped profiles.
        if (alias) updates.rate_type = rateTypeForAlias(alias);
        if (alias.invoice_schedule) {
          updates.recurring_frequency = alias.invoice_schedule === "15th_and_last" ? "semi_monthly" : "monthly";
        }
        updates.payer_alias_id = alias.id;
      }
      return base44.entities.BillingProfile.update(profileId, updates);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["all-billing-profiles-audit"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles"] });
      setFixingId(null);
      setFixValues({});
      toast({ title: "Profile updated" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Bulk auto-fix: fix all legacy values that have a known mapping
  const handleBulkFix = async () => {
    const autoFixable = problematic.filter(p => LEGACY_PAYER_MAP[p.payer_type]);
    if (!autoFixable.length) {
      toast({ title: "Nothing to auto-fix", description: "Only manually fixable items remain." });
      return;
    }
    setFixing(true);
    let fixed = 0;
    for (const p of autoFixable) {
      const newType = LEGACY_PAYER_MAP[p.payer_type];
      await fixMutation.mutateAsync({ profileId: p.id, payer_type: newType, aliases });
      fixed++;
    }
    setFixing(false);
    toast({ title: `Fixed ${fixed} profile(s)` });
  };

  return (
    <div>
      <PageHeader
        title="Billing Profile Audit"
        description="Identify and fix billing profiles with missing, generic, or legacy payer types"
      >
        <Button variant="outline" size="sm" onClick={() => setShowGood(!showGood)}>
          {showGood ? "Hide" : "Show"} Good ({good.length})
        </Button>
        {problematic.some(p => LEGACY_PAYER_MAP[p.payer_type]) && (
          <Button size="sm" onClick={handleBulkFix} disabled={fixing}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${fixing ? "animate-spin" : ""}`} />
            Auto-Fix Legacy ({problematic.filter(p => LEGACY_PAYER_MAP[p.payer_type]).length})
          </Button>
        )}
      </PageHeader>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3 mb-5">
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-2xl font-bold text-destructive">{problematic.length}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Need Attention</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-2xl font-bold text-emerald-600">{good.length}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Properly Configured</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-2xl font-bold text-foreground">{profiles.length}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Total Profiles</p>
          </CardContent>
        </Card>
      </div>

      {/* Search */}
      <div className="relative mb-4">
        <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          placeholder="Search by resident name, payer name, or payer type..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="pl-8 h-9"
        />
      </div>

      {loadingProfiles ? (
        <div className="flex justify-center py-12">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : problematic.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-3" />
            <p className="font-semibold text-emerald-700">All billing profiles look good!</p>
            <p className="text-sm text-muted-foreground mt-1">No payer type issues found.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-destructive mb-2">
            {filtered.length} profile(s) need attention:
          </p>
          {filtered.map(profile => {
            const resident = profile._resident;
            const isFixing = fixingId === profile.id;
            const selectedType = fixValues[profile.id] || "";
            const alias = selectedType ? findAlias(selectedType, aliases) : null;

            return (
              <Card key={profile.id} className="border-amber-200">
                <CardContent className="p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span className="font-medium text-sm">
                          {resident ? `${resident.first_name} ${resident.last_name}` : `Resident ${profile.resident_id}`}
                        </span>
                        <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700 border-amber-200">
                          {profile._reason}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span>Current payer name: <strong className="text-foreground">{profile.payer_name || "—"}</strong></span>
                        <span>Current type: <strong className="text-foreground">{profile.payer_type || "—"}</strong></span>
                        {profile.rate_amount && <span>Rate: <strong className="text-foreground">${profile.rate_amount}/{profile.rate_type}</strong></span>}
                        {profile.start_date && <span>Start: <strong className="text-foreground">{profile.start_date}</strong></span>}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={isFixing ? "secondary" : "outline"}
                      onClick={() => setFixingId(isFixing ? null : profile.id)}
                    >
                      {isFixing ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      Fix
                    </Button>
                  </div>

                  {isFixing && (
                    <div className="mt-3 pt-3 border-t flex items-end gap-3">
                      <div className="flex-1">
                        <p className="text-xs font-medium mb-1">Select correct payer type:</p>
                        <Select
                          value={selectedType}
                          onValueChange={v => setFixValues(prev => ({ ...prev, [profile.id]: v }))}
                        >
                          <SelectTrigger className="h-8 text-sm">
                            <SelectValue placeholder="Choose payer type..." />
                          </SelectTrigger>
                          <SelectContent>
                            {PAYER_TYPE_OPTIONS.filter(o => o.value !== "Other").map(o => (
                              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {alias && (
                          <p className="text-xs text-emerald-700 mt-1">
                            ✓ Will link to alias: <strong>{alias.alias}</strong>
                            {alias.payment_terms_days && ` · Net ${alias.payment_terms_days}`}
                          </p>
                        )}
                      </div>
                      <Button
                        size="sm"
                        disabled={!selectedType || fixMutation.isPending}
                        onClick={() => fixMutation.mutate({ profileId: profile.id, payer_type: selectedType, aliases })}
                      >
                        {fixMutation.isPending ? "Saving..." : "Apply Fix"}
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Good profiles */}
      {showGood && good.length > 0 && (
        <div className="mt-6">
          <p className="text-sm font-semibold text-emerald-700 mb-2">
            <CheckCircle2 className="w-4 h-4 inline mr-1" />{good.length} properly configured profile(s):
          </p>
          <div className="space-y-1">
            {good.map(profile => {
              const resident = residentMap[profile.resident_id];
              return (
                <div key={profile.id} className="flex items-center gap-3 text-xs py-1.5 px-3 bg-emerald-50 rounded-md border border-emerald-100">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span className="font-medium">
                    {resident ? `${resident.first_name} ${resident.last_name}` : profile.resident_id}
                  </span>
                  <span className="text-muted-foreground">{profile.payer_name}</span>
                  <Badge variant="outline" className="text-xs">{PAYER_TYPE_LABEL[profile.payer_type] || profile.payer_type}</Badge>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}