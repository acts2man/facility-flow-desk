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
import { AlertOctagon, Plus, Search } from "lucide-react";
import { logSecurityChange } from "@/lib/securityAudit";
import { todayLA } from "@/lib/dateLA";
import { reportClockState, incidentSavePayload, toLocalInput, fromLocalInput } from "@/lib/securityIncidentClock";

const STATUS_FILTERS = ["All", "open", "investigating", "resolved", "closed"];
const SEVERITIES = ["critical", "high", "medium", "low"];
const CATEGORIES = [
  "unauthorized_access",
  "data_breach",
  "malware",
  "phishing",
  "policy_violation",
  "lost_device",
  "insider_threat",
  "vendor_breach",
  "other",
];

const SEVERITY_BADGE = {
  critical: "bg-red-100 text-red-800",
  high:     "bg-orange-100 text-orange-800",
  medium:   "bg-amber-100 text-amber-800",
  low:      "bg-slate-100 text-slate-700",
};
const STATUS_BADGE = {
  open:           "bg-red-100 text-red-800",
  investigating:  "bg-amber-100 text-amber-800",
  resolved:       "bg-emerald-100 text-emerald-800",
  closed:         "bg-slate-100 text-slate-700",
};

const todayISO = () => todayLA();

const EMPTY_FORM = {
  title: "",
  severity: "medium",
  category: "unauthorized_access",
  status: "open",
  description: "",
  date_detected: "",
  date_resolved: "",
  assigned_to_email: "",
  affected_resource_type: "",
  affected_resource_id: "",
  ip_address: "",
  location: "",
  phi_involved: false,
  breach_notification_required: false,
  external_report_required: false,
  external_report_window_hours: 24,
  external_reported_at: "",
  external_report_reference: "",
  notes: "",
};

const CLOCK_BADGE = {
  overdue:  { cls: "bg-red-100 text-red-800",         label: "Report overdue" },
  due_soon: { cls: "bg-orange-100 text-orange-800",   label: "Report due soon" },
  on_time:  { cls: "bg-amber-50 text-amber-800",      label: "Report due" },
  reported: { cls: "bg-emerald-100 text-emerald-800", label: "Reported" },
  closed:   { cls: "bg-slate-100 text-slate-700",     label: "Closed, not reported" },
};

function formatDue(d) {
  if (!d) return "";
  return d.toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function pretty(s) {
  return (s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

export default function SecurityIncidents() {
  const { toast } = useToast();
  const [incidents, setIncidents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);

  const refresh = async () => {
    try {
      const data = await base44.entities.SecurityIncident?.list("-created_date") || [];
      setIncidents(data);
    } catch (error) {
      console.error("Error loading incidents:", error);
      toast({ title: "Couldn't load incidents", description: error.message, variant: "destructive" });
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
    let list = [...incidents];
    if (statusFilter !== "All") list = list.filter(i => i.status === statusFilter);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      list = list.filter(i =>
        i.title?.toLowerCase().includes(q) ||
        i.description?.toLowerCase().includes(q) ||
        i.assigned_to_email?.toLowerCase().includes(q)
      );
    }
    return list;
  }, [incidents, statusFilter, searchQuery]);

  const openCreate = () => {
    setEditingId(null);
    setFormData({ ...EMPTY_FORM, date_detected: todayISO() });
    setShowFormModal(true);
  };
  const openEdit = (incident) => {
    setEditingId(incident.id);
    setFormData({
      ...EMPTY_FORM,
      ...incident,
      phi_involved: !!incident.phi_involved,
      breach_notification_required: !!incident.breach_notification_required,
      external_report_required: !!incident.external_report_required,
      external_reported_at: toLocalInput(incident.external_reported_at),
      external_report_reference: incident.external_report_reference || "",
    });
    setShowFormModal(true);
  };

  const validate = () => {
    if (!formData.title.trim()) return "Title is required";
    if (!formData.description.trim()) return "Description is required";
    if (!formData.date_detected) return "Date detected is required";
    if (!SEVERITIES.includes(formData.severity)) return "Severity is invalid";
    if (!CATEGORIES.includes(formData.category)) return "Category is invalid";
    return null;
  };

  const handleSave = async () => {
    const err = validate();
    if (err) {
      toast({ title: "Missing required fields", description: err, variant: "destructive" });
      return;
    }
    const payload = incidentSavePayload({
      ...formData,
      external_reported_at: fromLocalInput(formData.external_reported_at),
    });
    try {
      let savedId;
      let mode;
      if (editingId) {
        await base44.entities.SecurityIncident.update(editingId, payload);
        savedId = editingId;
        mode = "update";
      } else {
        const created = await base44.entities.SecurityIncident.create(payload);
        savedId = created?.id || created?.data?.id;
        mode = "create";
      }
      logSecurityChange({
        entity_type: "SecurityIncident",
        entity_id: savedId,
        mode,
        description: `${pretty(payload.severity)} · ${payload.title}`,
      });
      await refresh();
      setShowFormModal(false);
      setEditingId(null);
      setFormData(EMPTY_FORM);
      toast({ title: editingId ? "Incident updated" : "Incident created" });
    } catch (error) {
      console.error("Error saving incident:", error);
      toast({ title: "Couldn't save incident", description: error.message, variant: "destructive" });
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Security Incidents"
        description="Track unauthorized access, breaches, and security events"
      >
        <Button onClick={openCreate} className="gap-2">
          <Plus className="w-4 h-4" /> New Incident
        </Button>
      </PageHeader>

      <Card className="mb-6">
        <CardContent className="pt-6 space-y-4">
          <div className="flex gap-4 items-center flex-wrap">
            <div className="flex-1 relative min-w-[240px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search title, description, or assignee…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <div className="flex gap-2">
              {STATUS_FILTERS.map(s => (
                <Button
                  key={s}
                  variant={statusFilter === s ? "default" : "outline"}
                  size="sm"
                  onClick={() => setStatusFilter(s)}
                  className="capitalize"
                >
                  {s === "All" ? "All" : pretty(s)}
                </Button>
              ))}
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filtered.length} of {incidents.length} incident(s)
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <AlertOctagon className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">
            {incidents.length === 0 ? "No Incidents Yet" : "No incidents match this filter"}
          </p>
          {incidents.length === 0 && (
            <Button onClick={openCreate} className="mt-2">Record Your First Incident</Button>
          )}
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Date Detected</TableHead>
                <TableHead>Assigned To</TableHead>
                <TableHead>Partner report</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(i => (
                <TableRow key={i.id} className="cursor-pointer hover:bg-muted/40" onClick={() => openEdit(i)}>
                  <TableCell>
                    <Badge className={SEVERITY_BADGE[i.severity] || "bg-slate-100 text-slate-700"}>
                      {pretty(i.severity)}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-medium max-w-[320px] truncate">{i.title}</TableCell>
                  <TableCell>
                    <Badge className={STATUS_BADGE[i.status] || "bg-slate-100 text-slate-700"}>
                      {pretty(i.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{pretty(i.category)}</TableCell>
                  <TableCell className="font-mono text-sm">{i.date_detected || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{i.assigned_to_email || "—"}</TableCell>
                  <TableCell>
                    {(() => {
                      const c = reportClockState(i);
                      const b = CLOCK_BADGE[c.state];
                      if (!b) return <span className="text-sm text-muted-foreground">—</span>;
                      return (
                        <Badge className={b.cls}>
                          {b.label}{c.dueAt && c.state !== "reported" ? ` · ${formatDue(c.dueAt)}` : ""}
                        </Badge>
                      );
                    })()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showFormModal} onOpenChange={setShowFormModal}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Incident" : "Record New Incident"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium">Title *</label>
              <Input
                value={formData.title}
                onChange={e => setFormData({ ...formData, title: e.target.value })}
                placeholder="Short summary of what happened"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-sm font-medium">Severity *</label>
                <select
                  value={formData.severity}
                  onChange={e => setFormData({ ...formData, severity: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm capitalize"
                >
                  {SEVERITIES.map(s => <option key={s} value={s}>{pretty(s)}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium">Category *</label>
                <select
                  value={formData.category}
                  onChange={e => setFormData({ ...formData, category: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm"
                >
                  {CATEGORIES.map(c => <option key={c} value={c}>{pretty(c)}</option>)}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium">Status *</label>
                <select
                  value={formData.status}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm capitalize"
                >
                  {["open", "investigating", "resolved", "closed"].map(s => (
                    <option key={s} value={s}>{pretty(s)}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Description *</label>
              <textarea
                value={formData.description}
                onChange={e => setFormData({ ...formData, description: e.target.value })}
                placeholder="What happened, who's affected, what's the impact"
                className="w-full h-28 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Date Detected *</label>
                <Input
                  type="date"
                  value={formData.date_detected}
                  onChange={e => setFormData({ ...formData, date_detected: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Date Resolved</label>
                <Input
                  type="date"
                  value={formData.date_resolved || ""}
                  onChange={e => setFormData({ ...formData, date_resolved: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Assigned To (email)</label>
                <Input
                  type="email"
                  value={formData.assigned_to_email}
                  onChange={e => setFormData({ ...formData, assigned_to_email: e.target.value })}
                  placeholder="user@example.com"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Affected Resource Type</label>
                <Input
                  value={formData.affected_resource_type}
                  onChange={e => setFormData({ ...formData, affected_resource_type: e.target.value })}
                  placeholder="resident_record, bank_account, system…"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Affected Resource ID</label>
                <Input
                  value={formData.affected_resource_id}
                  onChange={e => setFormData({ ...formData, affected_resource_id: e.target.value })}
                  placeholder="optional"
                />
              </div>
              <div>
                <label className="text-sm font-medium">IP Address</label>
                <Input
                  value={formData.ip_address}
                  onChange={e => setFormData({ ...formData, ip_address: e.target.value })}
                  placeholder="optional"
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Location</label>
              <Input
                value={formData.location}
                onChange={e => setFormData({ ...formData, location: e.target.value })}
                placeholder="city / region (optional)"
              />
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={formData.phi_involved}
                  onChange={e => setFormData({ ...formData, phi_involved: e.target.checked })}
                />
                PHI involved
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={formData.breach_notification_required}
                  onChange={e => setFormData({ ...formData, breach_notification_required: e.target.checked })}
                />
                HIPAA breach notification required
              </label>
            </div>
            <div className="rounded-md border p-3 space-y-3 bg-slate-50">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={!!formData.external_report_required}
                  onChange={e => setFormData({ ...formData, external_report_required: e.target.checked })}
                />
                Must be reported to a partner (for example a health plan's security team)
              </label>
              {formData.external_report_required && (
                <>
                  <p className="text-xs text-muted-foreground">
                    The CRM counts the hours from when the incident was detected and reminds the security team before
                    the deadline. It never sends the report: a person sends it and records the time below.
                  </p>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="text-sm font-medium">Report within (hours)</label>
                      <Input
                        type="number"
                        min={1}
                        value={formData.external_report_window_hours}
                        onChange={e => setFormData({ ...formData, external_report_window_hours: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="text-sm font-medium">Reported at</label>
                      <Input
                        type="datetime-local"
                        value={formData.external_reported_at || ""}
                        onChange={e => setFormData({ ...formData, external_reported_at: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="text-sm font-medium">Report reference</label>
                      <Input
                        value={formData.external_report_reference || ""}
                        onChange={e => setFormData({ ...formData, external_report_reference: e.target.value })}
                        placeholder="ticket or email subject"
                      />
                    </div>
                  </div>
                  {editingId && (() => {
                    const c = reportClockState(incidents.find(x => x.id === editingId));
                    return c.dueAt ? (
                      <p className="text-xs text-slate-700">Due by {formatDue(c.dueAt)} Pacific (as last saved).</p>
                    ) : null;
                  })()}
                </>
              )}
            </div>
            <div>
              <label className="text-sm font-medium">Notes / Investigation Timeline</label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Append-only timeline of investigation activity"
                className="w-full h-24 border rounded-md p-2 text-sm"
              />
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setShowFormModal(false)}>Cancel</Button>
              <Button onClick={handleSave}>{editingId ? "Save Changes" : "Create Incident"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
