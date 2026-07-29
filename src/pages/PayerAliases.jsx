import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Plus, Pencil, TestTube2, ChevronDown, ChevronRight,
  AlertTriangle, CheckCircle2, XCircle, Upload, Bell, Zap, ZapOff, Search
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import PayerAliasFormDialog from "@/components/payer/PayerAliasFormDialog";
import PayerAliasTestDialog from "@/components/payer/PayerAliasTestDialog";
import PortalLinkButton from "@/components/payer/PortalLinkButton";
import { BILLING_RULE_LABELS } from "@/lib/payerRules";

export default function PayerAliases() {
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [testOpen, setTestOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [expandedCard, setExpandedCard] = useState(null);
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: aliases = [], isLoading } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
  });

  const filtered = useMemo(() => {
    if (!search) return aliases;
    const q = search.toLowerCase();
    return aliases.filter(a => a.alias?.toLowerCase().includes(q) || a.canonical?.toLowerCase().includes(q));
  }, [aliases, search]);

  const activePayers = aliases.filter(a => a.active !== false);
  const manualCount = aliases.filter(a => a.manual_only).length;
  const portalCount = aliases.filter(a => a.requires_manual_portal_upload).length;

  const toggleMutation = useMutation({
    mutationFn: (alias) => base44.entities.PayerAlias.update(alias.id, { active: !alias.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["payer-aliases"] }),
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const toggleAutomationMutation = useMutation({
    mutationFn: (alias) => base44.entities.PayerAlias.update(alias.id, { automation_enabled: !alias.automation_enabled }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payer-aliases"] });
      toast({ title: "Success", description: "Automation status updated" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openEdit = (a) => { setEditing(a); setFormOpen(true); };
  const openNew = () => { setEditing(null); setFormOpen(true); };

  return (
    <div>
      <PageHeader
        title="Payer Alias Rules Engine"
        description="Single source of truth for billing logic, invoice schedules, and payer configuration"
      >
        <Button variant="outline" size="sm" onClick={() => setTestOpen(true)}>
          <TestTube2 className="w-3.5 h-3.5 mr-1.5" />Test Lookup
        </Button>
        <Button size="sm" onClick={openNew}>
          <Plus className="w-3.5 h-3.5 mr-1.5" />Add Payer
        </Button>
      </PageHeader>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
        {[
          { label: "Active Payers", value: activePayers.length, color: "text-foreground" },
          { label: "Manual Only", value: manualCount, color: manualCount > 0 ? "text-amber-600" : "text-foreground" },
          { label: "Portal Upload Required", value: portalCount, color: portalCount > 0 ? "text-blue-600" : "text-foreground" },
          { label: "Total Configured", value: aliases.length, color: "text-foreground" },
        ].map(s => (
          <Card key={s.label}>
            <CardContent className="p-4 text-center">
              <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Search */}
      <div className="relative mb-4">
        <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          placeholder="Search payer alias or canonical..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="pl-8 h-9"
        />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground text-sm">
            No payer aliases configured yet. Click "Add Payer" to create the billing rules.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map(a => (
            <PayerAliasCard
              key={a.id}
              alias={a}
              expanded={expandedCard === a.id}
              onToggleExpand={() => setExpandedCard(expandedCard === a.id ? null : a.id)}
              onEdit={() => openEdit(a)}
              onToggleActive={() => toggleMutation.mutate(a)}
              onToggleAutomation={() => toggleAutomationMutation.mutate(a)}
            />
          ))}
        </div>
      )}

      {formOpen && (
        <PayerAliasFormDialog
          alias={editing}
          onClose={() => setFormOpen(false)}
          onSaved={() => setFormOpen(false)}
        />
      )}
      {testOpen && <PayerAliasTestDialog aliases={aliases} onClose={() => setTestOpen(false)} />}
    </div>
  );
}

function PayerAliasCard({ alias, expanded, onToggleExpand, onEdit, onToggleActive, onToggleAutomation }) {
  const a = alias;

  return (
    <Card className={`transition-all ${a.active === false ? "opacity-60" : ""}`}>
      <div className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          {/* Left: name + badges */}
          <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
            <button onClick={onToggleExpand} className="flex items-center gap-1.5 group">
              {expanded ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
              <span className="font-semibold text-sm">{a.alias}</span>
            </button>
            <span className="text-xs text-muted-foreground font-mono">({a.canonical})</span>

            {a.billing_type && (
              <Badge variant="outline" className="text-xs capitalize">{a.billing_type}</Badge>
            )}
            {a.manual_only && (
              <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700 border-amber-200">
                <ZapOff className="w-3 h-3 mr-1" />Manual Only
              </Badge>
            )}
            {!a.manual_only && (
              <button
                onClick={onToggleAutomation}
                className="cursor-pointer"
              >
                <Badge variant="outline" className={`text-xs transition-colors ${
                  a.automation_enabled
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                    : "bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100"
                }`}>
                  {a.automation_enabled ? <Zap className="w-3 h-3 mr-1" /> : <ZapOff className="w-3 h-3 mr-1" />}
                  {a.automation_enabled ? "Automated" : "Manual"}
                </Badge>
              </button>
            )}
            {a.requires_manual_portal_upload && (
              <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 border-blue-200">
                <Upload className="w-3 h-3 mr-1" />Portal Upload
              </Badge>
            )}
            {a.alert_bookkeeping_on_generation && (
              <Badge variant="outline" className="text-xs bg-purple-50 text-purple-700 border-purple-200">
                <Bell className="w-3 h-3 mr-1" />Bookkeeping Alert
              </Badge>
            )}
            {a.active === false && (
              <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500">Inactive</Badge>
            )}
          </div>

          {/* Right: quick info + actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            {a.invoice_schedule && (
              <span className="text-xs text-muted-foreground hidden md:block">
                {BILLING_RULE_LABELS.invoice_schedule[a.invoice_schedule] || a.invoice_schedule}
              </span>
            )}
            <PortalLinkButton alias={a} variant="icon" />
            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={onEdit}>
              <Pencil className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>

        {/* Expanded detail */}
        {expanded && (
          <div className="mt-3 pt-3 border-t border-border grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-2 text-xs">
            <RuleRow label="Billing Type" value={BILLING_RULE_LABELS.billing_type[a.billing_type]} />
            <RuleRow label="Invoice Schedule" value={BILLING_RULE_LABELS.invoice_schedule[a.invoice_schedule]} />
            <RuleRow label="Billing Direction" value={BILLING_RULE_LABELS.billing_period_direction[a.billing_period_direction]} />
            <RuleRow label="Calculation Method" value={BILLING_RULE_LABELS.billing_calculation_method[a.billing_calculation_method]} />
            <RuleRow label="Pause Logic" value={BILLING_RULE_LABELS.pause_logic_type[a.pause_logic_type]} />
            <RuleRow label="Payment Terms" value={a.payment_terms_days ? `Net ${a.payment_terms_days}` : "—"} />
            <RuleRow label="Split 15/50 Rule" value={a.split_15_50_logic ? "Yes" : "No"} highlight={a.split_15_50_logic} />
            <RuleRow label="Manual Portal Upload" value={a.requires_manual_portal_upload ? "Yes" : "No"} highlight={a.requires_manual_portal_upload} />
            <RuleRow label="Bookkeeping Alert" value={a.alert_bookkeeping_on_generation ? "Yes" : "No"} highlight={a.alert_bookkeeping_on_generation} />
            <RuleRow label="Manual Only" value={a.manual_only ? "Yes" : "No"} highlight={a.manual_only} />
            <RuleRow label="Automation Enabled" value={a.automation_enabled ? "Yes" : "No"} highlight={a.automation_enabled} />
            {a.notes && <div className="col-span-full"><span className="text-muted-foreground">Notes: </span>{a.notes}</div>}
          </div>
        )}
      </div>
    </Card>
  );
}

function RuleRow({ label, value, highlight }) {
  if (!value || value === "—") return (
    <div>
      <span className="text-muted-foreground">{label}: </span>
      <span className="text-muted-foreground">—</span>
    </div>
  );
  return (
    <div>
      <span className="text-muted-foreground">{label}: </span>
      <span className={`font-medium ${highlight ? "text-primary" : "text-foreground"}`}>{value}</span>
    </div>
  );
}