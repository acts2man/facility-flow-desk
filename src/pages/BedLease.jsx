import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { Search, Plus, Trash2, ExternalLink, Users, LayoutDashboard } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { format, isPast, isToday, parseISO } from "date-fns";

// USD formatter for the amount-owed summary banner.
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const STATUS_COLORS = {
  not_contacted:             "bg-gray-100 text-gray-600",
  attempted:                 "bg-yellow-100 text-yellow-700",
  in_discussion:             "bg-blue-100 text-blue-700",
  meeting_scheduled:         "bg-purple-100 text-purple-700",
  site_assessment_scheduled: "bg-indigo-100 text-indigo-700",
  site_assessment_completed: "bg-cyan-100 text-cyan-700",
  vendor_meeting_scheduled:  "bg-teal-100 text-teal-700",
  agreement_reached:         "bg-green-100 text-green-700",
  active_lease:              "bg-green-600 text-white",
  declined:                  "bg-red-100 text-red-700",
  rejected:                  "bg-red-200 text-red-800",
  on_hold:                   "bg-orange-100 text-orange-700",
  program_closed:            "bg-gray-200 text-gray-600",
};

const PRIORITY_COLORS = { low: "bg-gray-100 text-gray-600", medium: "bg-blue-100 text-blue-700", high: "bg-orange-100 text-orange-700", urgent: "bg-red-100 text-red-700" };

// Readable labels for outreach_status pills. active_lease shows as "Vendorized".
const STATUS_LABEL = {
  not_contacted: "Not Contacted",
  attempted: "Attempted",
  in_discussion: "In Discussion",
  meeting_scheduled: "Meeting Scheduled",
  site_assessment_scheduled: "Site Assessment Scheduled",
  site_assessment_completed: "Site Assessment Completed",
  vendor_meeting_scheduled: "Vendor Meeting Scheduled",
  agreement_reached: "Agreement Reached",
  active_lease: "Vendorized",
  declined: "Declined",
  rejected: "Rejected",
  on_hold: "On Hold",
  program_closed: "Closed (bed lease ended)",
};
const statusLabel = (s) => STATUS_LABEL[s] || (s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());

const LANGUAGES = ["English","Spanish","Tagalog","Vietnamese","Chinese","Korean","Armenian","Russian","Farsi","Arabic","Hindi","Punjabi","Other"];

// The bed lease program ended on 2026-11-30. Its homes are kept as history
// (payouts, balances, 1099-MISC) under the "Closed bed lease (history)" pill
// and are left out of everything else on this page. Room and board homes
// (arrangement_type "room_and_board") are the live work here now.
export const CLOSED_STATUS = "program_closed";
export const isClosedHome = (f) => f?.outreach_status === CLOSED_STATUS;

const IN_DISCUSSION_STATUSES = ["in_discussion","meeting_scheduled","site_assessment_scheduled","site_assessment_completed","vendor_meeting_scheduled","agreement_reached"];

// Resident statuses that mean "no longer a current resident".
const EXCLUDED_RESIDENT_STATUSES = ["discharged","deceased","voluntary_left","evicted","archived"];

// Card sort tiers: active leases first, in-progress pipeline next, dead-end
// statuses (on hold / declined / rejected) always last. Alphabetical within tier.
const END_STATUSES = ["on_hold","declined","rejected"];
const statusTier = (s) => (s === "active_lease" ? 0 : END_STATUSES.includes(s) ? 2 : 1);

const EMPTY_FORM = { name:"", address:"", city:"", state:"CA", zip:"", phone:"", facility_number:"", licensee_name:"", contact_person:"", contact_email:"", capacity:"", priority:"medium", languages_spoken:[] };

// Hoisted to MODULE SCOPE so its component identity is stable across AddDialog
// re-renders. Previously this lived inside AddDialog, so every keystroke (which
// calls setForm) redefined it with a fresh identity, remounting the input and
// dropping focus after a single character. State/handlers are passed in as props.
function BedLeaseField({ name, label, type = "text", placeholder, form, setForm, errors, setErrors }) {
  return (
    <div>
      <Label className="text-xs mb-1 block">{label}{errors[name] && <span className="text-red-500 ml-1">*</span>}</Label>
      <Input type={type} value={form[name]} onChange={e => { setForm(p => ({ ...p, [name]: e.target.value })); setErrors(p => ({ ...p, [name]: "" })); }} placeholder={placeholder} className={`h-8 text-sm ${errors[name] ? "border-red-400" : ""}`} />
    </div>
  );
}

function AddDialog({ onClose }) {
  const qc = useQueryClient();
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});

  function validate() {
    const e = {};
    if (!form.name) e.name = "Required";
    if (!form.address) e.address = "Required";
    if (!form.city) e.city = "Required";
    if (!form.zip) e.zip = "Required";
    if (!form.phone) e.phone = "Required";
    if (!form.facility_number) e.facility_number = "Required";
    return e;
  }

  const saveMutation = useMutation({
    mutationFn: () => base44.entities.BedLeaseFacility.create({
      ...form,
      capacity: Number(form.capacity) || 0,
      beds_available: Number(form.capacity) || 0,
      outreach_status: "not_contacted",
    }),
    onSuccess: () => { qc.invalidateQueries(["bed-lease"]); onClose(); },
  });

  function handleSave() {
    const e = validate();
    if (Object.keys(e).length) { setErrors(e); return; }
    saveMutation.mutate();
  }

  function toggle(lang) {
    setForm(p => ({ ...p, languages_spoken: p.languages_spoken.includes(lang) ? p.languages_spoken.filter(l => l !== lang) : [...p.languages_spoken, lang] }));
  }

  const fieldProps = { form, setForm, errors, setErrors };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Add Facility</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-4 py-2 max-h-[70vh] overflow-y-auto">
          <div className="col-span-2"><BedLeaseField name="name" label="Facility Name *" {...fieldProps} /></div>
          <div className="col-span-2"><BedLeaseField name="address" label="Address *" {...fieldProps} /></div>
          <BedLeaseField name="city" label="City *" {...fieldProps} /><BedLeaseField name="state" label="State *" {...fieldProps} />
          <BedLeaseField name="zip" label="Zip *" {...fieldProps} /><BedLeaseField name="phone" label="Phone *" {...fieldProps} />
          <BedLeaseField name="facility_number" label="Facility Number (License) *" {...fieldProps} /><BedLeaseField name="licensee_name" label="Licensee Name" {...fieldProps} />
          <BedLeaseField name="contact_person" label="Contact Person" {...fieldProps} /><BedLeaseField name="contact_email" label="Contact Email" type="email" {...fieldProps} />
          <BedLeaseField name="capacity" label="Capacity" type="number" {...fieldProps} />
          <div>
            <Label className="text-xs mb-1 block">Priority</Label>
            <Select value={form.priority} onValueChange={v => setForm(p => ({ ...p, priority: v }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {["low","medium","high","urgent"].map(p => <SelectItem key={p} value={p} className="capitalize">{p}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label className="text-xs mb-2 block">Languages Spoken</Label>
            <div className="grid grid-cols-3 gap-2">
              {LANGUAGES.map(lang => (
                <div key={lang} className="flex items-center gap-2">
                  <Checkbox id={lang} checked={form.languages_spoken.includes(lang)} onCheckedChange={() => toggle(lang)} />
                  <label htmlFor={lang} className="text-xs cursor-pointer">{lang}</label>
                </div>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={saveMutation.isPending} onClick={handleSave}>
            {saveMutation.isPending ? "Saving..." : "Add Facility"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ facility, onClose }) {
  const qc = useQueryClient();
  const deleteMutation = useMutation({
    mutationFn: () => base44.entities.BedLeaseFacility.delete(facility.id),
    onSuccess: () => { qc.invalidateQueries(["bed-lease"]); onClose(); },
  });
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Delete Facility</DialogTitle></DialogHeader>
        <p className="text-sm">Are you sure you want to delete <strong>{facility.name}</strong>? This action cannot be undone.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate()}>
            {deleteMutation.isPending ? "Deleting..." : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FacilityCard({ facility, onDelete, residentCount = 0 }) {
  const navigate = useNavigate();
  const followup = facility.next_followup_date;
  const followupColor = followup && isPast(parseISO(followup)) ? "text-red-600" : followup && isToday(parseISO(followup)) ? "text-orange-500" : "text-muted-foreground";

  return (
    <Card className="h-full flex flex-col">
      <CardContent className="p-4 flex-1 flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-sm leading-snug">{facility.name}</p>
            <p className="text-xs text-muted-foreground">{facility.city}, {facility.state} {facility.zip}</p>
          </div>
          <div className="flex gap-1 shrink-0">
            <Badge className={`text-xs ${PRIORITY_COLORS[facility.priority] || ""}`}>{facility.priority}</Badge>
          </div>
        </div>
        <Badge className={`text-xs w-fit ${STATUS_COLORS[facility.outreach_status] || ""}`}>
          {facility.outreach_status?.replace(/_/g," ")}
        </Badge>
        <div className="text-xs text-muted-foreground space-y-0.5 flex-1">
          <p className="flex items-center gap-1 text-foreground font-medium">
            <Users className="w-3 h-3 text-muted-foreground" />
            {residentCount} resident{residentCount === 1 ? "" : "s"}
          </p>
          {facility.phone && <p>{facility.phone}</p>}
          <p>Capacity: <span className="text-foreground font-medium">{facility.capacity || "—"}</span></p>
          {facility.beds_available > 0 && <p className="text-green-600 font-medium">{facility.beds_available} beds available</p>}
          {facility.assigned_agent_email && <p>Agent: {facility.assigned_agent_email}</p>}
          {followup && <p className={followupColor}>Follow-up: {format(parseISO(followup), "MMM d, yyyy")}</p>}
        </div>
        {facility.languages_spoken?.length > 0 && (
          <div className="flex gap-1 flex-wrap">
            {facility.languages_spoken.slice(0, 3).map(l => <Badge key={l} variant="outline" className="text-xs">{l}</Badge>)}
            {facility.languages_spoken.length > 3 && <Badge variant="outline" className="text-xs">+{facility.languages_spoken.length - 3}</Badge>}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => navigate(`/bed-lease-detail?id=${facility.id}`)}>
            <ExternalLink className="w-3 h-3 mr-1" />View Details
          </Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive" onClick={() => onDelete(facility)}>
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function BedLease() {
  const navigate = useNavigate();
  const [statusTab, setStatusTab] = useState("all");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [addOpen, setAddOpen] = useState(false);
  const [delFacility, setDelFacility] = useState(null);

  const { data: allFacilities = [], isLoading } = useQuery({
    queryKey: ["bed-lease"],
    queryFn: () => base44.entities.BedLeaseFacility.list("-created_date"),
  });
  // Open homes drive every count and pill; closed bed lease homes only show
  // under their own history pill.
  const facilities = useMemo(() => allFacilities.filter(f => !isClosedHome(f)), [allFacilities]);
  const closedHomes = useMemo(() => allFacilities.filter(isClosedHome), [allFacilities]);

  // One query for all residents → count active residents per assigned_facility_id,
  // then map onto each card via its bed_lease_facility.facility_id (no per-card query).
  const { data: allResidents = [] } = useQuery({
    queryKey: ["bed-lease-resident-counts"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const activeCountByFacilityId = useMemo(() => {
    const m = {};
    for (const r of allResidents) {
      if (EXCLUDED_RESIDENT_STATUSES.includes(r.status)) continue;
      const fid = r.assigned_facility_id;
      if (!fid) continue;
      m[fid] = (m[fid] || 0) + 1;
    }
    return m;
  }, [allResidents]);
  const residentCountFor = (f) => activeCountByFacilityId[f.facility_id] || 0;

  // System-wide owed-to-homes totals for the summary banner. One list query;
  // sum `owed` over rows whose month matches the current / next calendar month.
  const { data: monthlyOwedRows = [] } = useQuery({
    queryKey: ["bed-lease-monthly-owed-all"],
    queryFn: () => base44.entities.BedLeaseMonthlyOwed.list(),
  });
  const pad2 = (n) => String(n).padStart(2, "0");
  const _now = new Date();
  const currentMonthStart = `${_now.getFullYear()}-${pad2(_now.getMonth() + 1)}-01`;
  const _next = new Date(_now.getFullYear(), _now.getMonth() + 1, 1);
  const nextMonthStart = `${_next.getFullYear()}-${pad2(_next.getMonth() + 1)}-01`;
  const monthLabel = (ymd) => new Date(`${ymd}T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const sumOwedForMonth = (monthStart) =>
    monthlyOwedRows
      .filter(r => String(r.month).slice(0, 10) === monthStart)
      .reduce((s, r) => s + (Number(r.owed) || 0), 0);
  const hasOwedData = monthlyOwedRows.length > 0;
  const dueThisMonth = sumOwedForMonth(currentMonthStart);
  const dueNextMonth = sumOwedForMonth(nextMonthStart);
  const homesWithResidents = useMemo(
    () => facilities.filter(f => residentCountFor(f) > 0),
    [facilities, activeCountByFacilityId],
  );

  const vendorized = facilities.filter(f => f.outreach_status === "active_lease");

  // Count records per outreach_status to build the status pills.
  const statusCounts = useMemo(() => {
    const m = {};
    for (const f of facilities) {
      const s = f.outreach_status || "unknown";
      m[s] = (m[s] || 0) + 1;
    }
    return m;
  }, [facilities]);

  // Pills: "All" (no filter, default) → "Vendorized" → one per OTHER status that
  // has at least one record. Zero-count statuses are hidden. Each shows its count.
  const statusPills = useMemo(() => {
    const pills = [{ key: "all", label: "All", count: facilities.length }];
    if (homesWithResidents.length > 0) {
      pills.push({ key: "__with_residents", label: "With Residents", count: homesWithResidents.length });
    }
    if (statusCounts.active_lease > 0) {
      pills.push({ key: "active_lease", label: "Vendorized", count: statusCounts.active_lease });
    }
    // Other statuses: known ones first (declaration order), then any unexpected values.
    const ordered = [
      ...Object.keys(STATUS_COLORS).filter(s => s !== "active_lease" && s !== CLOSED_STATUS),
      ...Object.keys(statusCounts).filter(s => s !== "active_lease" && !(s in STATUS_COLORS)),
    ];
    for (const s of ordered) {
      if ((statusCounts[s] || 0) > 0) {
        pills.push({ key: s, label: statusLabel(s), count: statusCounts[s] });
      }
    }
    if (closedHomes.length > 0) {
      pills.push({ key: CLOSED_STATUS, label: "Closed bed lease (history)", count: closedHomes.length });
    }
    return pills;
  }, [facilities.length, statusCounts, homesWithResidents.length, closedHomes.length]);

  const statCards = [
    { label: "Total Facilities", value: facilities.length, color: "text-blue-600" },
    { label: "Active Homes", value: vendorized.length, color: "text-green-600" },
    { label: "Not Contacted", value: facilities.filter(f => f.outreach_status === "not_contacted").length, color: "text-yellow-600" },
    { label: "In Discussion", value: facilities.filter(f => IN_DISCUSSION_STATUSES.includes(f.outreach_status)).length, color: "text-purple-600" },
    { label: "Available Beds", value: facilities.reduce((s, f) => s + (f.beds_available || 0), 0), color: "text-cyan-600" },
  ];

  const source =
    statusTab === "all" ? facilities :
    statusTab === "__with_residents" ? homesWithResidents :
    statusTab === CLOSED_STATUS ? closedHomes :
    facilities.filter(f => f.outreach_status === statusTab);
  const filtered = useMemo(() => {
    const matched = source.filter(f => {
      if (statusFilter !== "all" && f.outreach_status !== statusFilter) return false;
      if (priorityFilter !== "all" && f.priority !== priorityFilter) return false;
      if (!search) return true;
      const q = search.toLowerCase();
      const searchable = [f.name, f.address, f.city, f.state, f.zip, f.phone, f.facility_number, f.licensee_name, f.contact_person, f.contact_email, f.nurse_onsite === "yes" ? "nurse onsite" : "", ...(f.languages_spoken || [])].join(" ").toLowerCase();
      return searchable.includes(q);
    });
    // Tier order (active → in-progress → on_hold/declined/rejected), then A–Z by name.
    return matched.sort((a, b) => {
      const ta = statusTier(a.outreach_status);
      const tb = statusTier(b.outreach_status);
      if (ta !== tb) return ta - tb;
      return (a.name || "").localeCompare(b.name || "");
    });
  }, [source, search, statusFilter, priorityFilter]);

  return (
    <div>
      <PageHeader title="Room & Board" description="Outside homes that house our room and board residents. The bed lease program ended 11/30/2026; its homes are under Closed bed lease (history).">
        <Button size="sm" variant="outline" onClick={() => navigate("/bed-lease/payouts")}>
          <LayoutDashboard className="w-3.5 h-3.5 mr-1.5" />Payout Dashboard
        </Button>
        <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="w-3.5 h-3.5 mr-1.5" />Add Facility</Button>
      </PageHeader>

      {/* Owed-to-homes summary banner */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <p className="text-xs text-muted-foreground uppercase tracking-wide">Owed to room &amp; board homes</p>
          <p className="text-2xl font-bold mt-1">
            Due this month — {monthLabel(currentMonthStart)}: {hasOwedData ? usd.format(dueThisMonth) : "—"}
          </p>
          <p className="text-sm text-muted-foreground mt-1">
            Next month — {monthLabel(nextMonthStart)}: {hasOwedData ? usd.format(dueNextMonth) : "—"}
          </p>
        </CardContent>
      </Card>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-6">
        {statCards.map(s => (
          <Card key={s.label}><CardContent className="p-3">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
          </CardContent></Card>
        ))}
      </div>

      {/* Status pills: All (default) + one per status that has records */}
      <div className="flex flex-wrap gap-1 mb-4">
        {statusPills.map(pill => (
          <button
            key={pill.key}
            onClick={() => setStatusTab(pill.key)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium ${statusTab === pill.key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"}`}
          >
            {pill.label} ({pill.count})
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input placeholder="Search facilities..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 h-8 text-xs" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            {Object.keys(STATUS_COLORS).filter(s => s !== CLOSED_STATUS).map(s => <SelectItem key={s} value={s}>{s.replace(/_/g," ")}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={priorityFilter} onValueChange={setPriorityFilter}>
          <SelectTrigger className="w-32 h-8 text-xs"><SelectValue placeholder="All Priorities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Priorities</SelectItem>
            {["low","medium","high","urgent"].map(p => <SelectItem key={p} value={p} className="capitalize">{p}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {/* Grid */}
      {isLoading ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={Search} title="No facilities found" description="Try adjusting your filters or add a new facility." />
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map(f => <FacilityCard key={f.id} facility={f} onDelete={setDelFacility} residentCount={residentCountFor(f)} />)}
        </div>
      )}

      {addOpen && <AddDialog onClose={() => setAddOpen(false)} />}
      {delFacility && <DeleteDialog facility={delFacility} onClose={() => setDelFacility(null)} />}
    </div>
  );
}