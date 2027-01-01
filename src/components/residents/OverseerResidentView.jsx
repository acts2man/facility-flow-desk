import React, { useMemo, useState } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ShieldAlert, StickyNote, FileText, PauseCircle, RotateCcw, Pencil, LogOut } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { fetchOverseerPayerProfiles, fetchOverseerPayerAliases } from "@/lib/overseerHoldPayerApi";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ResidentNotesTab from "@/components/notes/ResidentNotesTab";
import MARTab from "@/components/care/MARTab";
import AssessmentsTab from "@/components/care/AssessmentsTab";
import FirstWeekCheckCard from "@/components/placement/FirstWeekCheckCard";
import ResidentAlertsTab from "@/components/residents/ResidentAlertsTab";
import ResidentTasksTab from "@/components/residents/ResidentTasksTab";
import ResidentIncidentsTab from "@/components/residents/ResidentIncidentsTab";
import OverseerReportIncident from "@/components/residents/OverseerReportIncident";
import ResidentOverviewCard from "@/components/residents/ResidentOverviewCard";
import AssignmentHistory from "@/components/residents/AssignmentHistory";
import OverseerComplianceTab from "@/components/overseer/resident/OverseerComplianceTab";
import OverseerDocumentsTab from "@/components/overseer/resident/OverseerDocumentsTab";
import OverseerContactsTab from "@/components/overseer/resident/OverseerContactsTab";
import TransportationTab from "@/components/residents/TransportationTab";
import HoldEventDialog from "@/components/billing/HoldEventDialog.jsx";
import ActiveHoldBanner from "@/components/billing/ActiveHoldBanner";
import HoldHistory from "@/components/billing/HoldHistory";
import DischargeDialog from "@/components/residents/DischargeDialog";
import {
  OVERSEER_RESIDENT_TABS, OVERSEER_TAB_LABELS, OVERSEER_NOTE_TYPE, OVERSEER_DENIED_TEXT,
  overseerTabOrDefault, overseerResidentAccess, overseerInsuranceRows, overseerHoldAction,
  overseerSsnMask, overseerSsnBlocker, overseerCanDischarge,
} from "@/lib/overseerResident";
import { overseerAddResidentSsn } from "@/lib/overseerSsnApi";
import { Input } from "@/components/ui/input";

// Administrator Overseer's resident page (see src/lib/overseerResident.js and docs/overseer-portal/CONTRACT_RESIDENT.md).
// Screen rules only. It mounts no billing, income or communications tab, no ResidentStickyHeader, and no
// transfer / discharge / status control, so none of those can be reached from here, including by ?tab= link.
// Holds (Troy, 2026-12-03: one source of truth): the staff page's own Place on Hold / Update Hold / Mark Returned buttons and the
// same HoldEventDialog, gated by overseerHoldAction (overseer role + her home). Update Hold is how a status change or a dated
// comment is saved (it appends to hold_reason_history), exactly as on the staff page. The dialog's discharge
// override is not reachable for her: its canOverride role list does not include home_overseer.

// Assessments, Alerts and Tasks are view only for her. Those components carry their own add / edit buttons and are not
// editable from here, so the wrapper disables every control inside it and hides the buttons and the "new task" link.
const READ_ONLY_WRAP = "[&_button]:hidden [&_a[href^='/tasks?new']]:hidden";
function ReadOnly({ children }) {
  return <fieldset disabled className={`min-w-0 border-0 p-0 m-0 ${READ_ONLY_WRAP}`}>{children}</fieldset>;
}

function fmtDate(d) {
  try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return "—"; }
}

// Insurance is view only and reads a fixed list of columns (overseerInsuranceRows). SSN (TKT-01083): she sees the last four
// only, and on a policy with no number saved she can add one through overseer_add_resident_ssn (her homes only, no PIN).
// The stored ciphertext never reaches this component's rows, and there is no reveal: once saved, only the last four show.
function OverseerSsnLine({ row, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const blocker = overseerSsnBlocker(value);
  const save = useMutation({
    mutationFn: () => overseerAddResidentSsn(row.id, value),
    onSuccess: (last4) => {
      setValue(""); setOpen(false);
      toast({ title: "SSN saved", description: `Only the last four (${last4}) will show from now on.` });
      qc.invalidateQueries({ queryKey: ["overseer-resident-insurance", residentId] });
    },
    onError: (e) => toast({ title: "SSN not saved", description: e.message, variant: "destructive" }),
  });
  const mask = overseerSsnMask(row);
  if (mask) return <dd className="font-mono">{mask}</dd>;
  if (!open) {
    return (
      <dd className="flex items-center gap-2 flex-wrap">
        <span className="text-muted-foreground">Not on file</span>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>Add SSN</Button>
      </dd>
    );
  }
  return (
    <dd className="space-y-1">
      <div className="flex items-center gap-2 flex-wrap">
        <Input
          type="password" inputMode="numeric" autoComplete="off" placeholder="9 digits" className="w-40"
          value={value} onChange={(e) => setValue(e.target.value)} aria-label="Social Security number"
        />
        <Button type="button" size="sm" disabled={!!blocker || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setValue(""); }}>Cancel</Button>
      </div>
      <p className="text-xs text-muted-foreground">{blocker || "After saving, only the last four digits show. You cannot view or change it again."}</p>
    </dd>
  );
}

function OverseerInsuranceView({ residentId }) {
  const { data: policies = [], isLoading } = useQuery({
    queryKey: ["overseer-resident-insurance", residentId],
    queryFn: () => base44.entities.InsurancePolicy.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const rows = useMemo(() => overseerInsuranceRows(policies), [policies]);
  if (isLoading) return <div className="text-sm text-muted-foreground">Loading…</div>;
  if (rows.length === 0) return <div className="text-center py-10 text-muted-foreground text-sm">No insurance policies on record.</div>;
  return (
    <div className="space-y-3">
      {rows.map((p) => (
        <div key={p.id} className="border rounded-lg p-4 bg-card">
          <div className="flex items-center gap-2 flex-wrap mb-2">
            <span className="font-semibold text-sm">{p.policy_name || "Policy"}</span>
            {p.is_primary && <Badge variant="outline" className="text-xs">Primary</Badge>}
            {p.status && <Badge variant="outline" className="text-xs capitalize">{p.status}</Badge>}
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <div><dt className="text-xs text-muted-foreground">Start</dt><dd>{fmtDate(p.insurance_start_date)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Expiration</dt><dd>{fmtDate(p.insurance_expiration_date)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Policy number</dt><dd>{p.policy_number || "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Case number</dt><dd>{p.case_number || "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">SSN</dt><OverseerSsnLine row={p} residentId={residentId} /></div>
            <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Mailing address</dt><dd>{p.mailing_address || "—"}</dd></div>
          </dl>
        </div>
      ))}
    </div>
  );
}

export default function OverseerResidentView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const { actualFunctionalRole, actualUser, functionalRole } = useAuth();
  const { allowedFacilityIds, isReady } = useFacilityAccess();
  const [activeTab, setActiveTab] = useState(() => overseerTabOrDefault(searchParams.get("tab") || "notes"));
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [holdDialogOpen, setHoldDialogOpen] = useState(false);
  const [holdDialogMode, setHoldDialogMode] = useState("place"); // "place" | "return"
  const [dischargeOpen, setDischargeOpen] = useState(false);

  const { data: resident, isLoading } = useQuery({
    queryKey: ["residents", "by-id", id, "overseer"],
    queryFn: () => base44.entities.Resident.filter({ id }).then(r => r[0]),
    enabled: !!id,
    staleTime: 30000,
  });
  const { data: assignments = [], isLoading: loadingAssign } = useQuery({
    queryKey: ["resident-assignments", id],
    queryFn: () => base44.entities.Assignment.filter({ resident_id: id }),
    enabled: !!id,
    staleTime: 30000,
  });
  // Same query and key as ResidentDetail, so the dialog's invalidation refreshes this page too.
  const { data: holdEvents = [] } = useQuery({
    queryKey: ["hold-events", id],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ resident_id: id }, "-hold_start", 20),
    enabled: !!id,
    staleTime: 30000,
  });
  // Payer facts for the shared hold dialog (no amounts). She cannot read billing_profile / payer_alias directly.
  const { data: overseerPayerProfiles = [] } = useQuery({
    queryKey: ["overseer-payer-profiles", id],
    queryFn: () => fetchOverseerPayerProfiles(id),
    enabled: !!id,
    staleTime: 30000,
  });
  const { data: overseerPayerAliases = [] } = useQuery({
    queryKey: ["overseer-payer-aliases"],
    queryFn: fetchOverseerPayerAliases,
    staleTime: 60000,
  });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list(), staleTime: 60000 });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list(), staleTime: 60000 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list(), staleTime: 60000 });

  const bedMap = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const noteMutation = useMutation({
    // Care notes ONLY. The type is fixed here, not chosen on screen.
    mutationFn: () => base44.entities.ResidentNote.create({
      resident_id: id, note_type: OVERSEER_NOTE_TYPE, body: noteText,
      author_user_id: actualUser?.id, author_role: actualFunctionalRole || null,
      pinned: false, attachments: [], thread: [],
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", id] });
      setNoteText(""); setNoteOpen(false); setActiveTab("notes");
      toast({ title: "Care note added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (isLoading || loadingAssign || !isReady) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!resident) return <div className="p-6 text-sm text-muted-foreground">Resident not found.</div>;

  const access = overseerResidentAccess({ resident, assignments, bedMap, roomMap, allowedFacilityIds });
  if (!access.ok) {
    return (
      <div className="max-w-md mx-auto mt-24 text-center space-y-3">
        <ShieldAlert className="w-10 h-10 mx-auto text-muted-foreground" />
        <h2 className="text-lg font-semibold">Not available</h2>
        <p className="text-sm text-muted-foreground">{OVERSEER_DENIED_TEXT[access.reason]}</p>
        <Button variant="outline" size="sm" onClick={() => navigate(-1)}>Go back</Button>
      </div>
    );
  }

  const activeAssignment = assignments.find(a => a.status === "active");
  const activeBed = bedMap[activeAssignment?.bed_id];
  const activeRoom = roomMap[activeBed?.room_id];
  const activeFacility = facilityMap[activeRoom?.facility_id];
  const name = `${resident.first_name} ${resident.last_name}`;
  const tab = overseerTabOrDefault(activeTab);
  const activeHoldEvent = holdEvents.find(e => e.status === "active");
  const holdAction = overseerHoldAction({ functionalRole, access, resident, activeHoldEvent });
  const canDischarge = overseerCanDischarge({ functionalRole, access, resident, activeAssignment });

  return (
    <div>
      <button onClick={() => navigate(-1)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Back
      </button>
      {/* The same banner the staff page shows for an active hold (reason, how long, payer name). "View hold history" opens her Hold History tab. */}
      <ActiveHoldBanner holdEvent={activeHoldEvent} onViewHistory={() => setActiveTab("holds")} />
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <Badge variant="outline" className="capitalize">{resident.status}</Badge>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => window.open(`/residents/${id}/face-sheet`, "_blank", "noopener,noreferrer")}>
            <FileText className="w-3.5 h-3.5 mr-1.5" />Face Sheet
          </Button>
          <Button size="sm" variant="outline" onClick={() => setNoteOpen(true)}>
            <StickyNote className="w-3.5 h-3.5 mr-1.5" />Add Care Note
          </Button>
          {holdAction === "return" && (
            <Button size="sm" variant="outline"
              className="border-amber-400 text-amber-700 hover:bg-amber-50"
              onClick={() => { setHoldDialogMode("update"); setHoldDialogOpen(true); }}>
              <Pencil className="w-3.5 h-3.5 mr-1.5" />Update Hold
            </Button>
          )}
          {holdAction === "return" && (
            <Button size="sm" variant="outline"
              className="border-emerald-400 text-emerald-700 hover:bg-emerald-50"
              onClick={() => { setHoldDialogMode("return"); setHoldDialogOpen(true); }}>
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />Mark Returned
            </Button>
          )}
          {holdAction === "place" && (
            <Button size="sm" variant="outline"
              onClick={() => { setHoldDialogMode("place"); setHoldDialogOpen(true); }}>
              <PauseCircle className="w-3.5 h-3.5 mr-1.5" />Place on Hold
            </Button>
          )}
          {canDischarge && (
            <Button size="sm" variant="outline" className="border-orange-300 text-orange-700 hover:bg-orange-50"
              onClick={() => setDischargeOpen(true)}>
              <LogOut className="w-3.5 h-3.5 mr-1.5" />Discharge
            </Button>
          )}
        </div>
      </div>

      <div className="mb-5">
        <ResidentOverviewCard
          resident={resident}
          activeFacility={activeFacility}
          activeRoom={activeRoom}
          activeBed={activeBed}
          activeAssignment={activeAssignment}
          overseer
        />
      </div>

      <Tabs value={tab} onValueChange={setActiveTab} className="mb-4">
        <TabsList className="mb-4 flex-wrap h-auto">
          {OVERSEER_RESIDENT_TABS.map((v) => <TabsTrigger key={v} value={v}>{OVERSEER_TAB_LABELS[v]}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="notes"><ResidentNotesTab residentId={id} focusNoteId={null} /></TabsContent>
        <TabsContent value="mar"><MARTab residentId={id} /></TabsContent>
        <TabsContent value="assessments"><div className="space-y-4"><FirstWeekCheckCard residentId={id} /><ReadOnly><AssessmentsTab residentId={id} /></ReadOnly></div></TabsContent>
        <TabsContent value="compliance"><OverseerComplianceTab resident={resident} /></TabsContent>
        <TabsContent value="documents"><OverseerDocumentsTab resident={resident} /></TabsContent>
        <TabsContent value="contacts"><OverseerContactsTab resident={resident} /></TabsContent>
        <TabsContent value="alerts"><ReadOnly><ResidentAlertsTab residentId={id} residentName={name} /></ReadOnly></TabsContent>
        <TabsContent value="tasks"><ReadOnly><ResidentTasksTab residentId={id} /></ReadOnly></TabsContent>
        <TabsContent value="insurance"><OverseerInsuranceView residentId={id} /></TabsContent>
        <TabsContent value="transportation"><TransportationTab residentId={resident.id} resident={resident} /></TabsContent>
        <TabsContent value="incidents">
          <div className="space-y-3">
            <div className="flex justify-end"><OverseerReportIncident residentId={id} residentName={name} facilityId={activeFacility?.id} /></div>
            <ResidentIncidentsTab residentId={id} />
          </div>
        </TabsContent>
        <TabsContent value="holds">
          {/* The same list the staff page shows. The payer facts come from her two read-only functions (no amounts). */}
          <HoldHistory residentId={id} resident={resident} billingProfiles={overseerPayerProfiles} readOnly canAddHoldPaperwork />
        </TabsContent>
        <TabsContent value="history">
          <AssignmentHistory assignments={assignments} bedMap={bedMap} roomMap={roomMap} facilityMap={facilityMap} />
        </TabsContent>
      </Tabs>

      {holdAction && (
        // The payer facts come from two read-only database functions (she reads no billing_profile or payer_alias row).
        <HoldEventDialog
          open={holdDialogOpen}
          onOpenChange={setHoldDialogOpen}
          mode={holdDialogMode}
          resident={resident}
          activeHoldEvent={activeHoldEvent}
          billingProfiles={overseerPayerProfiles}
          payerAliases={overseerPayerAliases}
        />
      )}

      {canDischarge && (
        <DischargeDialog isOverseer open={dischargeOpen} onOpenChange={setDischargeOpen}
          resident={resident} placementStart={activeAssignment?.start_date || null} />
      )}

      <Dialog open={noteOpen} onOpenChange={(v) => { setNoteOpen(v); if (!v) setNoteText(""); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Care Note</DialogTitle></DialogHeader>
          <div>
            <Label>Note *</Label>
            <Textarea value={noteText} onChange={e => setNoteText(e.target.value)} placeholder="Enter note..." className="min-h-[100px] mt-1" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteOpen(false)}>Cancel</Button>
            <Button onClick={() => noteMutation.mutate()} disabled={!noteText.trim() || noteMutation.isPending}>
              {noteMutation.isPending ? "Saving..." : "Save Note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
