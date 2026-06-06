import React, { useState, useEffect, useMemo } from "react";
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
import { useToast } from "@/components/ui/use-toast";
import { Bell, Plus, Search, Cog, User as UserIcon } from "lucide-react";
import { logSecurityChange } from "@/lib/securityAudit";

const STATUS_FILTERS = ["All", "open", "acknowledged", "investigating", "resolved", "dismissed"];
const SEVERITIES = ["high", "medium", "low"];
const ALERT_TYPES = [
  "brute_force_attempt",
  "stale_account",
  "certificate_expiry",
  "role_elevation_no_mfa",
  "phi_access_anomaly",
  "unusual_location",
  "vendor_breach_notification",
  "password_policy_violation",
  "unauthorized_export",
  "suspicious_session",
  "other",
];
const STATUSES_FOR_EDIT = ["open", "acknowledged", "investigating", "resolved", "dismissed"];

const SEVERITY_BADGE = {
  high:   "bg-red-100 text-red-800",
  medium: "bg-amber-100 text-amber-800",
  low:    "bg-slate-100 text-slate-700",
};
const STATUS_BADGE = {
  open:           "bg-red-100 text-red-800",
  acknowledged:   "bg-blue-100 text-blue-800",
  investigating:  "bg-amber-100 text-amber-800",
  resolved:       "bg-emerald-100 text-emerald-800",
  dismissed:      "bg-slate-100 text-slate-700",
};
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const OPEN_STATUSES = new Set(["open", "acknowledged", "investigating"]);

function pretty(s) {
  return (s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

const EMPTY_FORM = {
  severity: "medium",
  alert_type: "other",
  title: "",
  detail: "",
  action_label: "Investigate",
  related_user_email: "",
  related_resource_type: "",
  related_resource_id: "",
  ip_address: "",
  location: "",
  status: "open",
  assigned_to_email: "",
  resolution_notes: "",
};

export default function SecurityAlerts() {
  const { toast } = useToast();
  const [alerts, setAlerts] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingAlert, setEditingAlert] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [currentUserEmail, setCurrentUserEmail] = useState("");

  const refresh = async () => {
    try {
      const data = await base44.entities.SecurityAlert?.list("-created_date", 200) || [];
      setAlerts(data);
    } catch (error) {
      console.error("Error loading alerts:", error);
      toast({ title: "Couldn't load alerts", description: error.message, variant: "destructive" });
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await base44.auth.me();
        if (!cancelled) setCurrentUserEmail(me?.email || "");
      } catch { /* noop */ }
      await refresh();
      if (!cancelled) setIsLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    let list = [...alerts];
    if (statusFilter !== "All") list = list.filter(a => a.status === statusFilter);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      list = list.filter(a =>
        a.title?.toLowerCase().includes(q) ||
        a.detail?.toLowerCase().includes(q) ||
        a.related_user_email?.toLowerCase().includes(q) ||
        a.assigned_to_email?.toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      const aOpen = OPEN_STATUSES.has(a.status) ? 0 : 1;
      const bOpen = OPEN_STATUSES.has(b.status) ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      const sev = (SEVERITY_RANK[a.severity] ?? 99) - (SEVERITY_RANK[b.severity] ?? 99);
      if (sev !== 0) return sev;
      return (b.created_date || "").localeCompare(a.created_date || "");
    });
    return list;
  }, [alerts, statusFilter, searchQuery]);

  const openCreate = () => {
    setEditingAlert(null);
    setFormData({ ...EMPTY_FORM });
    setShowFormModal(true);
  };
  const openEdit = (alert) => {
    setEditingAlert(alert);
    setFormData({
      ...EMPTY_FORM,
      ...alert,
    });
    setShowFormModal(true);
  };

  const validate = () => {
    if (!formData.title.trim()) return "Title is required";
    if (!formData.detail.trim()) return "Detail is required";
    if (!SEVERITIES.includes(formData.severity)) return "Severity is invalid";
    if (!ALERT_TYPES.includes(formData.alert_type)) return "Alert type is invalid";
    return null;
  };

  const handleSave = async () => {
    const err = validate();
    if (err) {
      toast({ title: "Missing required fields", description: err, variant: "destructive" });
      return;
    }
    try {
      let savedId;
      let mode;
      if (editingAlert) {
        const payload = { ...formData };
        const wasResolved = editingAlert.status === "resolved" || editingAlert.status === "dismissed";
        const isResolved = payload.status === "resolved" || payload.status === "dismissed";
        if (!wasResolved && isResolved) {
          payload.resolved_at = new Date().toISOString();
          payload.resolved_by_email = currentUserEmail || payload.resolved_by_email || "";
        }
        await base44.entities.SecurityAlert.update(editingAlert.id, payload);
        savedId = editingAlert.id;
        mode = "update";
      } else {
        const payload = {
          ...formData,
          triggered_by: "manual",
          triggered_by_user_email: currentUserEmail || undefined,
          status: "open",
        };
        const created = await base44.entities.SecurityAlert.create(payload);
        savedId = created?.id || created?.data?.id;
        mode = "create";
      }
      logSecurityChange({
        entity_type: "SecurityAlert",
        entity_id: savedId,
        mode,
        description: `${pretty(formData.severity)} · ${formData.title}`,
      });
      await refresh();
      setShowFormModal(false);
      setEditingAlert(null);
      setFormData(EMPTY_FORM);
      toast({ title: editingAlert ? "Alert updated" : "Alert created" });
    } catch (error) {
      console.error("Error saving alert:", error);
      toast({ title: "Couldn't save alert", description: error.message, variant: "destructive" });
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Security Alerts"
        description="Live security signals — manually-created and (Phase 3) system-generated"
      >
        <Button onClick={openCreate} className="gap-2">
          <Plus className="w-4 h-4" /> New Alert
        </Button>
      </PageHeader>

      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex gap-4 items-center flex-wrap">
            <div className="flex-1 relative min-w-[240px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search title, detail, user, or assignee…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <div className="flex gap-2 flex-wrap">
              {STATUS_FILTERS.map(s => (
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
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filtered.length} of {alerts.length} alert(s)
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <Bell className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">
            {alerts.length === 0 ? "No Alerts Yet" : "No alerts match this filter"}
          </p>
          {alerts.length === 0 && (
            <Button onClick={openCreate} className="mt-2">Record Your First Alert</Button>
          )}
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Triggered</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(a => (
                <TableRow key={a.id} className="cursor-pointer hover:bg-muted/40" onClick={() => openEdit(a)}>
                  <TableCell>
                    <Badge className={SEVERITY_BADGE[a.severity] || "bg-slate-100 text-slate-700"}>
                      {pretty(a.severity)}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-medium max-w-[320px] truncate">{a.title}</TableCell>
                  <TableCell>
                    <Badge className="bg-slate-100 text-slate-700">{pretty(a.alert_type)}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge className={STATUS_BADGE[a.status] || "bg-slate-100 text-slate-700"}>
                      {pretty(a.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      {a.triggered_by === "system" ? <Cog className="w-3.5 h-3.5" /> : <UserIcon className="w-3.5 h-3.5" />}
                      <span>{a.triggered_by === "system" ? "system" : (a.triggered_by_user_email || "manual")}</span>
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-sm">{(a.created_date || "").slice(0, 10) || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showFormModal} onOpenChange={setShowFormModal}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingAlert ? "Edit Alert" : "Record New Alert"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Severity *</label>
                <select
                  value={formData.severity}
                  onChange={e => setFormData({ ...formData, severity: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {SEVERITIES.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium">Alert Type *</label>
                <select
                  value={formData.alert_type}
                  onChange={e => setFormData({ ...formData, alert_type: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {ALERT_TYPES.map(t => <option key={t} value={t}>{pretty(t)}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Title *</label>
              <Input
                value={formData.title}
                onChange={e => setFormData({ ...formData, title: e.target.value })}
                placeholder="Short summary of the alert"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Detail *</label>
              <textarea
                value={formData.detail}
                onChange={e => setFormData({ ...formData, detail: e.target.value })}
                placeholder="What signal triggered the alert and why does it matter?"
                className="w-full h-24 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Action Label</label>
                <Input
                  value={formData.action_label}
                  onChange={e => setFormData({ ...formData, action_label: e.target.value })}
                  placeholder="Investigate / Review / Deactivate"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Related User Email</label>
                <Input
                  type="email"
                  value={formData.related_user_email}
                  onChange={e => setFormData({ ...formData, related_user_email: e.target.value })}
                  placeholder="user@example.com (optional)"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Related Resource Type</label>
                <Input
                  value={formData.related_resource_type}
                  onChange={e => setFormData({ ...formData, related_resource_type: e.target.value })}
                  placeholder="audit_log_entry, login_attempt, baa, session…"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Related Resource ID</label>
                <Input
                  value={formData.related_resource_id}
                  onChange={e => setFormData({ ...formData, related_resource_id: e.target.value })}
                  placeholder="optional"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">IP Address</label>
                <Input
                  value={formData.ip_address}
                  onChange={e => setFormData({ ...formData, ip_address: e.target.value })}
                  placeholder="optional"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Location</label>
                <Input
                  value={formData.location}
                  onChange={e => setFormData({ ...formData, location: e.target.value })}
                  placeholder="optional"
                />
              </div>
            </div>

            {editingAlert && (
              <div className="border-t pt-4 space-y-3">
                <div className="text-xs font-semibold tracking-[0.12em] text-slate-500 uppercase">
                  Triage
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium">Status</label>
                    <select
                      value={formData.status}
                      onChange={e => setFormData({ ...formData, status: e.target.value })}
                      className="w-full border rounded-md p-2 text-sm"
                    >
                      {STATUSES_FOR_EDIT.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-medium">Assigned To (email)</label>
                    <Input
                      type="email"
                      value={formData.assigned_to_email}
                      onChange={e => setFormData({ ...formData, assigned_to_email: e.target.value })}
                      placeholder="user@example.com"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium">Resolution Notes</label>
                  <textarea
                    value={formData.resolution_notes}
                    onChange={e => setFormData({ ...formData, resolution_notes: e.target.value })}
                    placeholder="Auto-stamps resolved_at + resolved_by when status changes to resolved/dismissed"
                    className="w-full h-20 border rounded-md p-2 text-sm"
                  />
                </div>
              </div>
            )}

            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setShowFormModal(false)}>Cancel</Button>
              <Button onClick={handleSave}>{editingAlert ? "Save Changes" : "Create Alert"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
