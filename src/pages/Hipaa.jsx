import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/use-toast";
import { FileCheck, ClipboardCheck, Plus, Search } from "lucide-react";
import { logSecurityChange } from "@/lib/securityAudit";
import { effectiveBaaStatus } from "@/lib/baaStatus";

function pretty(s) {
  return (s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
function todayISO() {
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  return new Date().toISOString().slice(0, 10);
}
function addYearsISO(dateISO, years) {
  if (!dateISO) return "";
  const d = new Date(dateISO);
  if (Number.isNaN(d.getTime())) return "";
  d.setFullYear(d.getFullYear() + years);
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  return d.toISOString().slice(0, 10);
}

const BAA_STATUS_BADGE = {
  current:        "bg-emerald-100 text-emerald-800",
  expiring_soon:  "bg-amber-100 text-amber-800",
  expired:        "bg-red-100 text-red-800",
  not_signed:     "bg-slate-200 text-slate-800",
  pending_review: "bg-blue-100 text-blue-800",
};

const RISK_LEVEL_BADGE = {
  low:      "bg-emerald-100 text-emerald-800",
  moderate: "bg-blue-100 text-blue-800",
  high:     "bg-amber-100 text-amber-800",
  critical: "bg-red-100 text-red-800",
};

const VENDOR_TYPES = [
  "cloud_hosting", "email", "sms_messaging", "payment_processing",
  "backup", "analytics", "it_support", "accounting_software",
  "crm_platform", "other",
];
const BAA_STATUSES = ["current", "expiring_soon", "expired", "not_signed", "pending_review"];

const ASSESSOR_TYPES = ["internal", "external_consultant", "auditor", "self_assessment"];
const RISK_LEVELS = ["low", "moderate", "high", "critical"];
const ASSESSMENT_STATUSES = ["planned", "in_progress", "completed", "overdue"];
const REMEDIATION_STATUSES = ["not_started", "in_progress", "completed"];

const BAA_FORM_EMPTY = {
  vendor_name: "",
  vendor_type: "cloud_hosting",
  agreement_signed_date: "",
  effective_date: "",
  expiry_date: "",
  status: "current",
  contact_name: "",
  contact_email: "",
  contact_phone: "",
  document_url: "",
  scope_description: "",
  phi_access: true,
  data_categories: [],
  notes: "",
};

const RA_FORM_EMPTY = {
  assessment_date: "",
  completed_date: "",
  assessor_name: "",
  assessor_type: "internal",
  scope: "",
  overall_risk_level: "moderate",
  findings: "",
  recommendations: "",
  remediation_status: "not_started",
  next_assessment_due: "",
  status: "completed",
  document_url: "",
  notes: "",
};

// ── BAA Tab ──────────────────────────────────────────────────────────────────
function BAATab() {
  const { toast } = useToast();
  const [list, setList] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState(BAA_FORM_EMPTY);
  const [dataCategoriesText, setDataCategoriesText] = useState("");

  const refresh = async () => {
    try {
      const data = await base44.entities.BusinessAssociateAgreement?.list("expiry_date") || [];
      setList(data);
    } catch (error) {
      console.error("Error loading BAAs:", error);
      toast({ title: "Couldn't load BAAs", description: error.message, variant: "destructive" });
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await refresh();
      if (!cancelled) setIsLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    let l = [...list];
    if (statusFilter !== "All") {
      l = l.filter(b => effectiveBaaStatus(b) === statusFilter);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      l = l.filter(b =>
        b.vendor_name?.toLowerCase().includes(q) ||
        b.scope_description?.toLowerCase().includes(q) ||
        b.contact_email?.toLowerCase().includes(q)
      );
    }
    return l;
  }, [list, statusFilter, searchQuery]);

  const openCreate = () => {
    setEditingId(null);
    setFormData({ ...BAA_FORM_EMPTY, agreement_signed_date: todayISO(), effective_date: todayISO() });
    setDataCategoriesText("");
    setShowModal(true);
  };
  const openEdit = (baa) => {
    setEditingId(baa.id);
    setFormData({
      ...BAA_FORM_EMPTY,
      ...baa,
      phi_access: !!baa.phi_access,
      data_categories: Array.isArray(baa.data_categories) ? baa.data_categories : [],
    });
    setDataCategoriesText((baa.data_categories || []).join(", "));
    setShowModal(true);
  };

  const validate = () => {
    if (!formData.vendor_name.trim()) return "Vendor name is required";
    if (!formData.scope_description.trim()) return "Scope description is required";
    if (!formData.agreement_signed_date) return "Agreement signed date is required";
    if (!formData.effective_date) return "Effective date is required";
    if (!formData.expiry_date) return "Expiry date is required";
    return null;
  };

  const handleSave = async () => {
    const err = validate();
    if (err) {
      toast({ title: "Missing required fields", description: err, variant: "destructive" });
      return;
    }
    const dataCategories = dataCategoriesText
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    const payload = { ...formData, data_categories: dataCategories };
    try {
      let savedId;
      let mode;
      if (editingId) {
        await base44.entities.BusinessAssociateAgreement.update(editingId, payload);
        savedId = editingId;
        mode = "update";
      } else {
        const created = await base44.entities.BusinessAssociateAgreement.create(payload);
        savedId = created?.id || created?.data?.id;
        mode = "create";
      }
      logSecurityChange({
        entity_type: "BusinessAssociateAgreement",
        entity_id: savedId,
        mode,
        description: `${payload.vendor_name} (${pretty(payload.vendor_type)})`,
      });
      await refresh();
      setShowModal(false);
      setEditingId(null);
      setFormData(BAA_FORM_EMPTY);
      setDataCategoriesText("");
      toast({ title: editingId ? "BAA updated" : "BAA created" });
    } catch (error) {
      console.error("Error saving BAA:", error);
      toast({ title: "Couldn't save BAA", description: error.message, variant: "destructive" });
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-48"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex-1 relative min-w-[240px] max-w-md">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search vendor, scope, or contact email…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <Button onClick={openCreate} className="gap-2">
              <Plus className="w-4 h-4" /> New BAA
            </Button>
          </div>
          <div className="flex gap-2 flex-wrap">
            {["All", "current", "expiring_soon", "expired"].map(s => (
              <Button
                key={s}
                variant={statusFilter === s ? "default" : "outline"}
                size="sm"
                onClick={() => setStatusFilter(s)}
              >
                {s === "All" ? "All" : pretty(s)}
              </Button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filtered.length} of {list.length} BAA(s)
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <FileCheck className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">
            {list.length === 0 ? "No BAAs Recorded Yet" : "No BAAs match this filter"}
          </p>
          {list.length === 0 && (
            <Button onClick={openCreate} className="mt-2">Add Your First BAA</Button>
          )}
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Vendor</TableHead>
                <TableHead>Vendor Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Expiry Date</TableHead>
                <TableHead>PHI Access</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(b => {
                const eff = effectiveBaaStatus(b);
                return (
                  <TableRow key={b.id} className="cursor-pointer hover:bg-muted/40" onClick={() => openEdit(b)}>
                    <TableCell className="font-medium">{b.vendor_name}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{pretty(b.vendor_type)}</TableCell>
                    <TableCell>
                      <Badge className={BAA_STATUS_BADGE[eff] || "bg-slate-100 text-slate-700"}>
                        {pretty(eff)}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-sm">{b.expiry_date || "—"}</TableCell>
                    <TableCell>
                      <Badge className={b.phi_access ? "bg-violet-100 text-violet-800" : "bg-slate-100 text-slate-600"}>
                        {b.phi_access ? "Yes" : "No"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showModal} onOpenChange={setShowModal}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit BAA" : "New Business Associate Agreement"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Vendor Name *</label>
                <Input
                  value={formData.vendor_name}
                  onChange={e => setFormData({ ...formData, vendor_name: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Vendor Type *</label>
                <select
                  value={formData.vendor_type}
                  onChange={e => setFormData({ ...formData, vendor_type: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {VENDOR_TYPES.map(t => <option key={t} value={t}>{pretty(t)}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-sm font-medium">Signed Date *</label>
                <Input
                  type="date"
                  value={formData.agreement_signed_date}
                  onChange={e => setFormData({ ...formData, agreement_signed_date: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Effective Date *</label>
                <Input
                  type="date"
                  value={formData.effective_date}
                  onChange={e => setFormData({ ...formData, effective_date: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Expiry Date *</label>
                <Input
                  type="date"
                  value={formData.expiry_date}
                  onChange={e => setFormData({ ...formData, expiry_date: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Scope Description *</label>
              <textarea
                value={formData.scope_description}
                onChange={e => setFormData({ ...formData, scope_description: e.target.value })}
                placeholder="What services / data does this vendor handle?"
                className="w-full h-24 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-sm font-medium">Contact Name</label>
                <Input
                  value={formData.contact_name}
                  onChange={e => setFormData({ ...formData, contact_name: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Contact Email</label>
                <Input
                  type="email"
                  value={formData.contact_email}
                  onChange={e => setFormData({ ...formData, contact_email: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Contact Phone</label>
                <Input
                  value={formData.contact_phone}
                  onChange={e => setFormData({ ...formData, contact_phone: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Document URL</label>
              <Input
                value={formData.document_url}
                onChange={e => setFormData({ ...formData, document_url: e.target.value })}
                placeholder="https://… link to signed BAA"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Stored Status</label>
                <select
                  value={formData.status}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {BAA_STATUSES.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                </select>
                <p className="text-xs text-muted-foreground mt-1">
                  List view recomputes &ldquo;expiring_soon&rdquo;/&ldquo;expired&rdquo; from the expiry date.
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm pt-6">
                <input
                  type="checkbox"
                  checked={formData.phi_access}
                  onChange={e => setFormData({ ...formData, phi_access: e.target.checked })}
                />
                Vendor accesses or stores PHI
              </label>
            </div>
            <div>
              <label className="text-sm font-medium">Data Categories (comma-separated)</label>
              <Input
                value={dataCategoriesText}
                onChange={e => setDataCategoriesText(e.target.value)}
                placeholder="resident_demographics, clinical_records, financial"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Notes</label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                className="w-full h-20 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setShowModal(false)}>Cancel</Button>
              <Button onClick={handleSave}>{editingId ? "Save Changes" : "Create BAA"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Risk Assessment Tab ──────────────────────────────────────────────────────
function RiskAssessmentTab() {
  const { toast } = useToast();
  const [list, setList] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState(RA_FORM_EMPTY);

  const refresh = async () => {
    try {
      const data = await base44.entities.RiskAssessment?.list("-assessment_date") || [];
      setList(data);
    } catch (error) {
      console.error("Error loading risk assessments:", error);
      toast({ title: "Couldn't load risk assessments", description: error.message, variant: "destructive" });
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await refresh();
      if (!cancelled) setIsLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    let l = [...list];
    if (statusFilter !== "All") {
      const target = statusFilter.toLowerCase().replace(/ /g, "_");
      l = l.filter(r => r.status === target);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      l = l.filter(r =>
        r.assessor_name?.toLowerCase().includes(q) ||
        r.scope?.toLowerCase().includes(q) ||
        r.findings?.toLowerCase().includes(q)
      );
    }
    return l;
  }, [list, statusFilter, searchQuery]);

  const openCreate = () => {
    setEditingId(null);
    const today = todayISO();
    setFormData({ ...RA_FORM_EMPTY, assessment_date: today, next_assessment_due: addYearsISO(today, 1) });
    setShowModal(true);
  };
  const openEdit = (ra) => {
    setEditingId(ra.id);
    setFormData({ ...RA_FORM_EMPTY, ...ra });
    setShowModal(true);
  };

  const validate = () => {
    if (!formData.assessment_date) return "Assessment date is required";
    if (!formData.assessor_name.trim()) return "Assessor name is required";
    if (!formData.scope.trim()) return "Scope is required";
    if (!formData.findings.trim()) return "Findings are required";
    if (!formData.next_assessment_due) return "Next assessment due date is required";
    return null;
  };

  const handleSave = async () => {
    const err = validate();
    if (err) {
      toast({ title: "Missing required fields", description: err, variant: "destructive" });
      return;
    }
    const payload = { ...formData };
    if (!payload.completed_date) delete payload.completed_date;
    try {
      let savedId;
      let mode;
      if (editingId) {
        await base44.entities.RiskAssessment.update(editingId, payload);
        savedId = editingId;
        mode = "update";
      } else {
        const created = await base44.entities.RiskAssessment.create(payload);
        savedId = created?.id || created?.data?.id;
        mode = "create";
      }
      logSecurityChange({
        entity_type: "RiskAssessment",
        entity_id: savedId,
        mode,
        description: `${pretty(payload.assessor_type)} · ${payload.assessor_name} · ${pretty(payload.overall_risk_level)} risk`,
      });
      await refresh();
      setShowModal(false);
      setEditingId(null);
      setFormData(RA_FORM_EMPTY);
      toast({ title: editingId ? "Risk assessment updated" : "Risk assessment created" });
    } catch (error) {
      console.error("Error saving risk assessment:", error);
      toast({ title: "Couldn't save risk assessment", description: error.message, variant: "destructive" });
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-48"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex-1 relative min-w-[240px] max-w-md">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search assessor, scope, or findings…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <Button onClick={openCreate} className="gap-2">
              <Plus className="w-4 h-4" /> New Assessment
            </Button>
          </div>
          <div className="flex gap-2 flex-wrap">
            {["All", "completed", "in_progress", "overdue"].map(s => (
              <Button
                key={s}
                variant={statusFilter === s ? "default" : "outline"}
                size="sm"
                onClick={() => setStatusFilter(s)}
              >
                {s === "All" ? "All" : pretty(s)}
              </Button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filtered.length} of {list.length} assessment(s)
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <ClipboardCheck className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">
            {list.length === 0 ? "No Risk Assessments Yet" : "No assessments match this filter"}
          </p>
          {list.length === 0 && (
            <Button onClick={openCreate} className="mt-2">Record Your First Assessment</Button>
          )}
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Assessment Date</TableHead>
                <TableHead>Assessor</TableHead>
                <TableHead>Risk Level</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Next Due</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(r => (
                <TableRow key={r.id} className="cursor-pointer hover:bg-muted/40" onClick={() => openEdit(r)}>
                  <TableCell className="font-mono text-sm">{r.assessment_date || "—"}</TableCell>
                  <TableCell>
                    <div className="font-medium">{r.assessor_name}</div>
                    <div className="text-xs text-muted-foreground">{pretty(r.assessor_type)}</div>
                  </TableCell>
                  <TableCell>
                    <Badge className={RISK_LEVEL_BADGE[r.overall_risk_level] || "bg-slate-100 text-slate-700"}>
                      {pretty(r.overall_risk_level)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{pretty(r.status)}</TableCell>
                  <TableCell className="font-mono text-sm">{r.next_assessment_due || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showModal} onOpenChange={setShowModal}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Risk Assessment" : "New Risk Assessment"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Assessment Date *</label>
                <Input
                  type="date"
                  value={formData.assessment_date}
                  onChange={e => {
                    const v = e.target.value;
                    setFormData(prev => ({
                      ...prev,
                      assessment_date: v,
                      next_assessment_due: prev.next_assessment_due || addYearsISO(v, 1),
                    }));
                  }}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Completed Date</label>
                <Input
                  type="date"
                  value={formData.completed_date || ""}
                  onChange={e => setFormData({ ...formData, completed_date: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Assessor Name *</label>
                <Input
                  value={formData.assessor_name}
                  onChange={e => setFormData({ ...formData, assessor_name: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Assessor Type *</label>
                <select
                  value={formData.assessor_type}
                  onChange={e => setFormData({ ...formData, assessor_type: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {ASSESSOR_TYPES.map(t => <option key={t} value={t}>{pretty(t)}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Scope *</label>
              <textarea
                value={formData.scope}
                onChange={e => setFormData({ ...formData, scope: e.target.value })}
                placeholder="What systems, processes, or controls were assessed?"
                className="w-full h-20 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-sm font-medium">Overall Risk Level *</label>
                <select
                  value={formData.overall_risk_level}
                  onChange={e => setFormData({ ...formData, overall_risk_level: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {RISK_LEVELS.map(l => <option key={l} value={l}>{pretty(l)}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium">Status *</label>
                <select
                  value={formData.status}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {ASSESSMENT_STATUSES.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium">Remediation Status</label>
                <select
                  value={formData.remediation_status}
                  onChange={e => setFormData({ ...formData, remediation_status: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {REMEDIATION_STATUSES.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Findings *</label>
              <textarea
                value={formData.findings}
                onChange={e => setFormData({ ...formData, findings: e.target.value })}
                placeholder="Summary of findings and identified risks"
                className="w-full h-28 border rounded-md p-2 text-sm"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Recommendations</label>
              <textarea
                value={formData.recommendations}
                onChange={e => setFormData({ ...formData, recommendations: e.target.value })}
                placeholder="Recommended remediation steps"
                className="w-full h-24 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Next Assessment Due *</label>
                <Input
                  type="date"
                  value={formData.next_assessment_due}
                  onChange={e => setFormData({ ...formData, next_assessment_due: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Document URL</label>
                <Input
                  value={formData.document_url}
                  onChange={e => setFormData({ ...formData, document_url: e.target.value })}
                  placeholder="https://… link to full report"
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Notes</label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                className="w-full h-20 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setShowModal(false)}>Cancel</Button>
              <Button onClick={handleSave}>{editingId ? "Save Changes" : "Create Assessment"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Hub ──────────────────────────────────────────────────────────────────────
export default function Hipaa() {
  const location = useLocation();
  const navigate = useNavigate();
  const initialTab = new URLSearchParams(location.search).get("tab") === "risk" ? "risk" : "baas";
  const [tab, setTab] = useState(initialTab);

  // Keep tab state in sync with the query string when the user clicks tabs.
  const onTabChange = (next) => {
    setTab(next);
    const params = new URLSearchParams(location.search);
    params.set("tab", next);
    navigate({ pathname: location.pathname, search: `?${params.toString()}` }, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="HIPAA Compliance"
        description="Business associate agreements and risk assessments"
      />
      <Tabs value={tab} onValueChange={onTabChange}>
        <TabsList>
          <TabsTrigger value="baas">Business Associate Agreements</TabsTrigger>
          <TabsTrigger value="risk">Risk Assessments</TabsTrigger>
        </TabsList>
        <TabsContent value="baas" className="pt-4">
          <BAATab />
        </TabsContent>
        <TabsContent value="risk" className="pt-4">
          <RiskAssessmentTab />
        </TabsContent>
      </Tabs>
    </>
  );
}
