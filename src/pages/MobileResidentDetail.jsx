import { useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, AlertTriangle, Pill, FileText, User as UserIcon } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { telHref } from "@/lib/telHref";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import OverviewTab from "@/components/mobile/residents/tabs/OverviewTab";
import NotesTab from "@/components/mobile/residents/tabs/NotesTab";
import MARTab from "@/components/mobile/residents/tabs/MARTab";
import DocumentsTab from "@/components/mobile/residents/tabs/DocumentsTab";
import BillingTab from "@/components/mobile/residents/tabs/BillingTab";
import MoreTab from "@/components/mobile/residents/tabs/MoreTab";
import CareNoteComposer from "@/components/mobile/residents/CareNoteComposer";
import IncidentReportWizard from "@/components/mobile/residents/IncidentReportWizard";
import DoNotReadmitBanner from "@/components/residents/DoNotReadmitBanner";
import CustomRateBanner from "@/components/residents/CustomRateBanner";
import DischargedResidentBanner from "@/components/residents/DischargedResidentBanner";
import DoNotReadmitBadge from "@/components/residents/DoNotReadmitBadge";
import EditDischargeDialog from "@/components/residents/EditDischargeDialog";
import DoNotReadmitFlagDialog from "@/components/residents/DoNotReadmitFlagDialog";
import { useAuth } from "@/lib/AuthContext";
import { canManageDoNotReadmit, canRemoveDoNotReadmit } from "@/lib/doNotReadmit";
import { isDischargeStatus } from "@/lib/dischargeTypes";

// Mobile resident detail page.
// Composition:
//   - Sticky page header (custom — replaces the global MobileTopBar title
//     because we need a back arrow and the resident's name with status,
//     not just a generic title)
//   - Three primary-action buttons: Care Note (opens CareNoteComposer),
//     Incident (opens IncidentReportWizard), MAR (switches to MAR tab)
//   - Horizontally-scrollable tab bar
//   - Active tab content

const TABS = [
  { key: "overview",  label: "Overview" },
  { key: "notes",     label: "Notes" },
  { key: "mar",       label: "MAR" },
  { key: "documents", label: "Documents" },
  { key: "billing",   label: "Billing" },
  { key: "more",      label: "More" },
];

export default function MobileResidentDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState("overview");
  const [noteOpen, setNoteOpen] = useState(false);
  const [incidentOpen, setIncidentOpen] = useState(false);
  const [editDischargeOpen, setEditDischargeOpen] = useState(false);
  const [dnrDialogMode, setDnrDialogMode] = useState(null); // null | "set" | "remove"
  const { actualFunctionalRole, actualUser } = useAuth();
  const canFlagDnr = canManageDoNotReadmit(actualFunctionalRole, actualUser?.role);
  const canRemoveDnr = canRemoveDoNotReadmit(actualFunctionalRole);

  const { data: resident, isLoading } = useQuery({
    queryKey: ["resident", id],
    queryFn: () => base44.entities.Resident.get(id),
    enabled: !!id,
  });

  // Resolve placement via Assignment chain (per CLAUDE.md).
  const { data: assignments = [] } = useQuery({
    queryKey: ["assignments"],
    queryFn: () => base44.entities.Assignment.list(),
  });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });

  const placement = useMemo(() => {
    if (!id) return null;
    const assignment = assignments.find(a => a.resident_id === id && a.status === "active");
    if (!assignment) return null;
    const bed = beds.find(b => b.id === assignment.bed_id) || null;
    const room = bed ? rooms.find(r => r.id === bed.room_id) || null : null;
    const facility = room ? facilities.find(f => f.id === room.facility_id) || null : null;
    return { assignment, bed, room, facility };
  }, [id, assignments, beds, rooms, facilities]);

  const fullName = resident?.full_name
    || `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim()
    || "Resident";

  // Override the mobile shell title with the resident's name.
  useMobileTitle(resident ? fullName : "Resident");

  const initials = resident
    ? (resident.first_name?.[0] || "") + (resident.last_name?.[0] || "")
    : "";
  const facilityName = placement?.facility?.name?.replace(/^#\d+\s*/, "") || "Unassigned";
  const roomBed = [placement?.room?.room_number, placement?.bed?.bed_label].filter(Boolean).join(" / ");
  // Facility phone (public.facility.phone). Rendered only when dialable; NULL /
  // "" / whitespace (common for outside/partner homes) renders nothing at all.
  const facilityTel = telHref(placement?.facility?.phone);
  const facilityPhone = facilityTel ? String(placement.facility.phone).trim() : null;

  if (isLoading || !resident) {
    return (
      <div className="space-y-3 animate-pulse">
        <div className="h-24 bg-muted rounded-xl" />
        <div className="h-12 bg-muted rounded-xl" />
        <div className="h-40 bg-muted rounded-xl" />
      </div>
    );
  }

  return (
    <>
      {/* Resident header */}
      <div className="bg-card border border-border rounded-xl p-4 mb-3">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Back"
            className="h-11 w-11 -ml-2 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          {resident.profile_image_url ? (
            <img
              src={resident.profile_image_url}
              alt={fullName}
              className="w-14 h-14 rounded-full object-cover shrink-0"
            />
          ) : (
            <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center text-base font-bold text-primary shrink-0">
              {initials || <UserIcon className="w-6 h-6" />}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground truncate">{fullName}</h1>
            <DoNotReadmitBadge resident={resident} className="mt-0.5" />
            <p className="text-xs text-muted-foreground truncate">
              {facilityName}{roomBed ? ` · ${roomBed}` : ""}
            </p>
            {facilityPhone && (
              <a
                href={facilityTel}
                className="block text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline truncate mt-0.5"
              >
                {facilityPhone}
              </a>
            )}
          </div>
        </div>

        {/* Primary actions */}
        <div className="grid grid-cols-3 gap-2 mt-4">
          <button
            type="button"
            onClick={() => setNoteOpen(true)}
            className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-md bg-primary/10 text-primary text-[11px] font-medium"
          >
            <FileText className="w-4 h-4" />
            Care note
          </button>
          <button
            type="button"
            onClick={() => setIncidentOpen(true)}
            className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-md bg-destructive/10 text-destructive text-[11px] font-medium"
          >
            <AlertTriangle className="w-4 h-4" />
            Incident
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("mar")}
            className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-md bg-primary/10 text-primary text-[11px] font-medium"
          >
            <Pill className="w-4 h-4" />
            MAR
          </button>
        </div>
      </div>

      {/* Do-Not-Readmit safety banner (non-collapsible) */}
      <DoNotReadmitBanner
        resident={resident}
        canRemove={canRemoveDnr && !isDischargeStatus(resident.status)}
        onRemove={() => setDnrDialogMode("remove")}
      />

      {/* Discharged / deceased — same banner and actions as desktop. */}
      <DischargedResidentBanner
        resident={resident}
        onEditDischarge={() => setEditDischargeOpen(true)}
        onFlagDnr={() => setDnrDialogMode("set")}
        onRemoveDnr={() => setDnrDialogMode("remove")}
        canFlagDnr={canFlagDnr}
        canRemoveDnr={canRemoveDnr}
      />
      <EditDischargeDialog
        open={editDischargeOpen}
        onOpenChange={setEditDischargeOpen}
        resident={resident}
        canFlagDnr={canFlagDnr}
      />
      <DoNotReadmitFlagDialog
        open={!!dnrDialogMode}
        onOpenChange={(v) => { if (!v) setDnrDialogMode(null); }}
        resident={resident}
        mode={dnrDialogMode || "set"}
      />

      {/* Custom rate (informational) — approved exception to the standard rate */}
      <CustomRateBanner residentId={resident?.id} />

      {/* Tab bar */}
      <div className="sticky top-0 z-10 -mx-4 px-4 bg-background/95 backdrop-blur border-b border-border">
        <div className="overflow-x-auto mobile-scroll -mx-1 px-1 py-2">
          <div className="flex gap-1 min-w-max">
            {TABS.map(t => {
              const active = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setActiveTab(t.key)}
                  aria-pressed={active}
                  className={`min-h-[40px] px-4 rounded-full text-sm font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-card text-foreground/80 border border-border hover:bg-accent/60"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Tab content */}
      <div className="mt-3">
        {activeTab === "overview" ? <OverviewTab resident={resident} placement={placement} /> : null}
        {activeTab === "notes" ? <NotesTab resident={resident} /> : null}
        {activeTab === "mar" ? <MARTab resident={resident} /> : null}
        {activeTab === "documents" ? <DocumentsTab resident={resident} /> : null}
        {activeTab === "billing" ? <BillingTab resident={resident} /> : null}
        {activeTab === "more" ? <MoreTab resident={resident} /> : null}
      </div>

      {/* Overlays */}
      <CareNoteComposer
        open={noteOpen}
        onOpenChange={setNoteOpen}
        residentId={resident.id}
        residentName={fullName}
      />
      <IncidentReportWizard
        open={incidentOpen}
        onOpenChange={setIncidentOpen}
        residentId={resident.id}
        residentName={fullName}
        careHomeId={placement?.facility?.id}
      />
    </>
  );
}
