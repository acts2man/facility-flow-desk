import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { User, Building2, Bed, AlertTriangle, Stethoscope, Phone } from "lucide-react";
import { base44 } from "@/api/base44Client";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import { HOLD_REASON_LABELS } from "@/lib/holdLogic";

// Resident detail Overview tab — mobile.
// Summary card: identity, current placement (Assignment → Bed → Room → Facility),
// hold status (ResidentHoldEvent), active alerts (ResidentAlert), primary contact
// preview (BillingContact or equivalent — best effort).

function formatStatus(s) {
  const map = {
    active:        { label: "Active",       chip: "bg-emerald-50 text-emerald-700 border-emerald-200" },
    pending:       { label: "Pending",      chip: "bg-amber-50 text-amber-700 border-amber-200" },
    on_hold:       { label: "On Hold",      chip: "bg-amber-100 text-amber-800 border-amber-300" },
    hospitalized:  { label: "Hospitalized", chip: "bg-red-50 text-red-700 border-red-200" },
    discharged:    { label: "Discharged",   chip: "bg-gray-100 text-gray-600 border-gray-200" },
    deceased:      { label: "Deceased",     chip: "bg-gray-100 text-gray-600 border-gray-200" },
  };
  return map[s] || { label: s || "Active", chip: "bg-gray-100 text-gray-700 border-gray-200" };
}

function Row({ icon: Icon, label, value }) {
  return (
    <div className="flex items-start gap-3 py-2.5">
      {Icon ? <Icon className="w-4 h-4 mt-0.5 text-muted-foreground shrink-0" /> : null}
      <div className="flex-1 min-w-0">
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
        <p className="text-sm text-foreground mt-0.5 break-words">{value || "—"}</p>
      </div>
    </div>
  );
}

export default function OverviewTab({ resident, placement }) {
  const residentId = resident?.id;
  const status = formatStatus(resident?.status);

  const { data: activeHolds = [] } = useQuery({
    queryKey: ["resident-holds", residentId],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ resident_id: residentId, status: "active" }),
    enabled: !!residentId,
  });

  const { data: residentAlerts = [] } = useQuery({
    queryKey: ["resident-alerts-active"],
    queryFn: () => base44.entities.ResidentAlert.filter({ is_active: true }),
  });
  const myAlerts = useMemo(
    () => residentAlerts.filter(a => a.resident_id === residentId),
    [residentAlerts, residentId],
  );

  const age = useMemo(() => {
    if (!resident?.date_of_birth) return null;
    try {
      const d = new Date(resident.date_of_birth);
      return Math.abs(new Date(Date.now() - d.getTime()).getUTCFullYear() - 1970);
    } catch {
      return null;
    }
  }, [resident?.date_of_birth]);

  const facilityName = placement?.facility?.name?.replace(/^#\d+\s*/, "") || "Unassigned";
  const roomBed = [placement?.room?.room_number, placement?.bed?.bed_label].filter(Boolean).join(" / ");
  const dob = resident?.date_of_birth
    ? new Date(resident.date_of_birth).toLocaleDateString()
    : null;

  return (
    <div className="space-y-3">
      {/* Status & holds */}
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-2">
          <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${status.chip}`}>
            {status.label}
          </span>
          {activeHolds.length > 0 ? (
            <span className="text-[10px] uppercase tracking-wider bg-red-50 text-red-700 border border-red-200 rounded px-1.5 py-0.5">
              On hold · {HOLD_REASON_LABELS[activeHolds[0].hold_reason] || activeHolds[0].hold_reason || "active"}
            </span>
          ) : null}
        </div>
        <Row icon={User} label="Date of birth" value={dob ? `${dob}${age ? ` (${age} yrs)` : ""}` : null} />
        <Row icon={Building2} label="Facility" value={facilityName} />
        <Row icon={Bed} label="Room / Bed" value={roomBed || null} />
      </div>

      {/* Active alerts */}
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-2">
          <AlertTriangle className="w-4 h-4 text-amber-600" />
          <h3 className="text-sm font-semibold text-foreground">Active alerts</h3>
        </div>
        {myAlerts.length === 0 ? (
          <MobileEmptyState title="No active alerts" subtitle="This resident has no flagged conditions or concerns." />
        ) : (
          <ul className="space-y-2">
            {myAlerts.map(a => (
              <li key={a.id} className="text-sm">
                <p className="font-medium text-foreground">{a.alert_type || a.reason || "Alert"}</p>
                {a.note ? <p className="text-xs text-muted-foreground mt-0.5">{a.note}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Primary contact preview (best effort — Resident may carry these inline) */}
      {resident?.primary_contact_name || resident?.primary_contact_phone ? (
        <div className="bg-card border border-border rounded-xl p-4">
          <div className="flex items-center gap-2 mb-2">
            <Phone className="w-4 h-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">Primary contact</h3>
          </div>
          <Row icon={null} label="Name" value={resident.primary_contact_name} />
          <Row icon={null} label="Phone" value={resident.primary_contact_phone} />
        </div>
      ) : null}

      {/* Clinical summary placeholder — the desktop Clinical tab doesn't exist
          as a separate tab today, so leave a tiny pointer rather than a stub. */}
      <div className="bg-card border border-border rounded-xl p-4 flex items-start gap-3">
        <Stethoscope className="w-4 h-4 text-muted-foreground mt-0.5" />
        <p className="text-xs text-muted-foreground leading-relaxed">
          Clinical summary lives across Assessments and Active Alerts above. A dedicated mobile
          clinical view will land when assessment data is consolidated.
        </p>
      </div>
    </div>
  );
}
