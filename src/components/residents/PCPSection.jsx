import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import PCPBypassReviewedBanner from "@/components/alerts/PCPBypassReviewedBanner";
import { format } from "date-fns";
import { Pencil, Stethoscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canEditPCP, canEditResidentRecordFields } from "@/lib/permissions";
import { PCP_STATUS_MEDICARE, PCP_STATUS_LABELS, MEDICARE_PCP_NOTE, medicareChosenDoctor, medicarePcpNote } from "@/lib/pcpStatus";
import { saveDialogPcp } from "@/lib/pcpSave";
import { isOverseerRole, overseerSaveResidentFields } from "@/lib/overseerResidentFieldsApi";

/**
 * PCPSection — Primary Care Physician display + Edit PCP dialog.
 *
 * Extracted verbatim from ResidentOverviewCard so PCP can live alongside
 * transportation on the "PCP & Transportation" tab. Behavior is unchanged:
 * the same Resident.update writes (pcp_status + appointment/override fields),
 * the same pcp_unknown_at_import auto-resolve pass, and the same static
 * "Transportation: MotivCare alert sent on activation" label. The activation
 * alert (firePCPAlert) is untouched and continues to fire from the wizard.
 *
 * Props:
 *   resident   — the resident record
 *   onUpdated  — optional callback fired after a successful save (parent refetch)
 */
export default function PCPSection({ resident, onUpdated }) {
  // Permission gate uses the REAL identity, never the impersonated one.
  // Editing PCP status/appointment/override is admin/management-only (incl.
  // RSC); the read-only PCP display stays visible to everyone.
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = canEditPCP(actualFunctionalRole, actualUser?.role) && canEditResidentRecordFields(actualFunctionalRole);
  const qc = useQueryClient();
  const [editPCPOpen, setEditPCPOpen] = useState(false);
  const [savingPCP, setSavingPCP] = useState(false);
  const [pcpForm, setPcpForm] = useState({
    pcp_status: resident.pcp_status || (resident.cheema_pcp === true ? "cheema" : null),
    cheema_appt_date: resident.cheema_appt_date || "",
    cheema_appt_time: resident.cheema_appt_time || "",
    current_pcp_name: resident.current_pcp_name || "",
    current_pcp_phone: resident.current_pcp_phone || "",
    pcp_address: resident.pcp_address || "",
    pcp_notes: resident.pcp_notes || "",
    pcp_appointment_date: resident.pcp_appointment_date || "",
    pcp_appointment_time: resident.pcp_appointment_time || "",
    pcp_override_reason: resident.pcp_override_reason || "",
    pcp_override_reason_category: resident.pcp_override_reason_category || "",
    pcp_override_expires_at: resident.pcp_override_expires_at || "",
  });

  const handleSavePCP = async () => {
    setSavingPCP(true);
    await saveDialogPcp(base44, resident, pcpForm, isOverseerRole(actualFunctionalRole) ? (u) => overseerSaveResidentFields(resident.id, "pcp", u) : null);
    qc.invalidateQueries({ queryKey: ["residents"] });
    onUpdated?.();
    setSavingPCP(false);
    setEditPCPOpen(false);
  };

  return (
    <>
      <PCPBypassReviewedBanner resident={resident} />

      {/* Primary Care Section — always visible */}
      <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Stethoscope className="w-3.5 h-3.5 text-violet-700" />
            <p className="text-sm font-bold text-violet-900 uppercase tracking-wide">Primary Care Physician (PCP)</p>
          </div>
          {canManage && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs text-violet-700 hover:text-violet-900"
              onClick={() => {
                setPcpForm({
                  pcp_status: resident.pcp_status || (resident.cheema_pcp ? "cheema" : null),
                  cheema_appt_date: resident.cheema_appt_date || "",
                  cheema_appt_time: resident.cheema_appt_time || "",
                  current_pcp_name: resident.current_pcp_name || "",
                  current_pcp_phone: resident.current_pcp_phone || "",
                  pcp_address: resident.pcp_address || "",
                  pcp_notes: resident.pcp_notes || "",
                  pcp_appointment_date: resident.pcp_appointment_date || "",
                  pcp_appointment_time: resident.pcp_appointment_time || "",
                  pcp_override_reason: resident.pcp_override_reason || "",
                });
                setEditPCPOpen(true);
              }}
            >
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          )}
        </div>

        {/* No PCP status yet */}
        {!resident.pcp_status && resident.cheema_pcp === null && resident.cheema_pcp === undefined && (
          <p className="text-xs text-violet-700 italic">No PCP information on file — click Edit to add.</p>
        )}

        {/* CHEEMA */}
        {(resident.pcp_status === "cheema" || (!resident.pcp_status && resident.cheema_pcp === true)) && (
          <div className="space-y-1.5">
            <div><span className="text-xs text-muted-foreground block">PCP Status</span>
              <span className="text-sm font-semibold text-emerald-700">Cheema PCP</span></div>
            {resident.pcp_address && <div><span className="text-xs text-muted-foreground block">PCP Address</span>
              <span className="text-sm font-medium text-foreground">{resident.pcp_address}</span></div>}
            {resident.cheema_appt_date ? (
              <div><span className="text-xs text-muted-foreground block">First Appointment</span>
                <span className="text-sm font-medium text-foreground">
                  {format(new Date(resident.cheema_appt_date + "T00:00:00"), "MMM d, yyyy")}
                  {resident.cheema_appt_time ? ` at ${resident.cheema_appt_time}` : ""}
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-destructive">⚠ Appointment not yet scheduled</span>
                {canManage && (
                  <Button size="sm" variant="outline" className="h-6 text-xs border-destructive text-destructive hover:bg-destructive/10"
                    onClick={() => { setPcpForm({ pcp_status: "cheema", cheema_appt_date: "", cheema_appt_time: "", current_pcp_name: "", current_pcp_phone: "", pcp_address: resident.pcp_address || "", pcp_appointment_date: "", pcp_appointment_time: "", pcp_override_reason: "", pcp_override_reason_category: "", pcp_override_expires_at: "" }); setEditPCPOpen(true); }}>
                    Schedule
                  </Button>
                )}
              </div>
            )}
            <div><span className="text-xs text-muted-foreground block">Transportation</span>
              <span className="text-xs text-foreground">MotivCare alert sent on activation</span></div>
          </div>
        )}

        {/* EXISTING PCP */}
        {(resident.pcp_status === "existing" || (!resident.pcp_status && resident.cheema_pcp === false && !resident.pcp_override_reason)) && (
          <div className="space-y-1.5">
            <div><span className="text-xs text-muted-foreground block">PCP Status</span>
              <span className="text-sm font-semibold text-amber-700">Existing PCP</span></div>
            {resident.current_pcp_name && <div><span className="text-xs text-muted-foreground block">PCP Name</span>
              <span className="text-sm font-medium text-foreground">{resident.current_pcp_name}</span></div>}
            {resident.current_pcp_phone && <div><span className="text-xs text-muted-foreground block">PCP Phone</span>
              <span className="text-sm font-medium text-foreground">{resident.current_pcp_phone}</span></div>}
            {resident.pcp_address && <div><span className="text-xs text-muted-foreground block">PCP Address</span>
              <span className="text-sm font-medium text-foreground">{resident.pcp_address}</span></div>}
            {(resident.pcp_appointment_date) ? (
              <div><span className="text-xs text-muted-foreground block">Appointment</span>
                <span className="text-sm font-medium text-foreground">
                  {format(new Date(resident.pcp_appointment_date + "T00:00:00"), "MMM d, yyyy")}
                  {resident.pcp_appointment_time ? ` at ${resident.pcp_appointment_time}` : ""}
                </span>
              </div>
            ) : (
              <span className="text-xs text-amber-700">No appointment date on file</span>
            )}
            <div><span className="text-xs text-muted-foreground block">Transportation</span>
              <span className="text-xs text-foreground">MotivCare alert sent on activation</span></div>
          </div>
        )}

        {/* MEDICARE — no PCP required; chosen doctor optional */}
        {resident.pcp_status === PCP_STATUS_MEDICARE && (() => {
          const doctor = medicareChosenDoctor(resident);
          const note = medicarePcpNote(resident);
          return (
            <div className="space-y-1.5">
              <div><span className="text-xs text-muted-foreground block">PCP Status</span>
                <span className="text-sm font-semibold text-sky-700">{PCP_STATUS_LABELS[PCP_STATUS_MEDICARE]}</span></div>
              {doctor && (
                <div>
                  <span className="text-xs text-muted-foreground block">Chosen doctor</span>
                  {doctor.name && <span className="text-sm font-medium text-foreground block">{doctor.name}</span>}
                  {doctor.phone && <span className="text-sm text-foreground block">{doctor.phone}</span>}
                  {doctor.address && <span className="text-sm text-foreground block">{doctor.address}</span>}
                </div>
              )}
              {note && (
                <div>
                  <span className="text-xs text-muted-foreground block">Notes</span>
                  <span className="text-sm text-foreground block whitespace-pre-wrap">{note}</span>
                </div>
              )}
            </div>
          );
        })()}

        {/* OVERRIDE */}
        {(resident.pcp_status === "override" || (!resident.pcp_status && resident.pcp_override_reason)) && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-destructive">⚠ Bypass — No Appointment</span>
            </div>
            {resident.pcp_override_reason_category && (
              <div>
                <span className="text-xs text-muted-foreground block">Category</span>
                <span className="text-sm text-foreground">
                  {({
                    hospice: "Hospice",
                    external_doctor: "External doctor",
                    family_declined: "Family declined",
                    resident_refused: "Resident refused",
                    other: "Other",
                  })[resident.pcp_override_reason_category] || resident.pcp_override_reason_category}
                </span>
              </div>
            )}
            <div>
              <span className="text-xs text-muted-foreground block">Expires</span>
              <span className="text-sm text-foreground">
                {resident.pcp_override_expires_at
                  ? format(new Date(resident.pcp_override_expires_at + "T00:00:00"), "MMM d, yyyy")
                  : "Permanent"}
              </span>
            </div>
            {resident.pcp_override_reason && <div><span className="text-xs text-muted-foreground block">Notes</span>
              <span className="text-sm text-foreground">{resident.pcp_override_reason}</span></div>}
            {resident.pcp_override_by && <div><span className="text-xs text-muted-foreground block">Entered By</span>
              <span className="text-sm text-foreground">{resident.pcp_override_by}</span></div>}
            {resident.pcp_override_date && <div><span className="text-xs text-muted-foreground block">Recorded</span>
              <span className="text-sm text-foreground">{format(new Date(resident.pcp_override_date), "MMM d, yyyy")}</span></div>}
            {canManage && (
              <Button size="sm" className="w-full mt-1 bg-primary hover:bg-primary/90 text-xs"
                onClick={() => { setPcpForm({ pcp_status: "cheema", cheema_appt_date: "", cheema_appt_time: "", current_pcp_name: "", current_pcp_phone: "", pcp_address: resident.pcp_address || "", pcp_appointment_date: "", pcp_appointment_time: "", pcp_override_reason: "", pcp_override_reason_category: "", pcp_override_expires_at: "" }); setEditPCPOpen(true); }}>
                Schedule Appointment
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Edit PCP Dialog */}
      <Dialog open={editPCPOpen} onOpenChange={setEditPCPOpen}>
        <DialogContent className="max-w-sm max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit Primary Care Physician</DialogTitle></DialogHeader>
          <PCPEditForm pcpForm={pcpForm} setPcpForm={setPcpForm} hasNotesColumn={Object.prototype.hasOwnProperty.call(resident || {}, "pcp_notes")} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditPCPOpen(false)}>Cancel</Button>
            <Button onClick={handleSavePCP} disabled={savingPCP}>{savingPCP ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The Edit Primary Care Physician dialog's fields (status radios + the
 * per-status inputs). Exported so the form can be rendered by tests.
 */
export function PCPEditForm({ pcpForm, setPcpForm, hasNotesColumn = true }) {
  return (
    <div className="space-y-3">
      <div>
        <Label>PCP Status</Label>
        <div className="flex flex-col gap-2 mt-2">
          {[
            { value: "cheema", label: "Cheema PCP" },
            { value: "existing", label: "Existing PCP" },
            { value: "override", label: "Bypass (no appointment)" },
            { value: "unknown", label: "Unknown — to investigate" },
            { value: PCP_STATUS_MEDICARE, label: PCP_STATUS_LABELS[PCP_STATUS_MEDICARE] },
          ].map(opt => (
            <div key={opt.value} className="flex items-center gap-2">
              <input type="radio" id={`pcp_edit_${opt.value}`} checked={pcpForm.pcp_status === opt.value}
                onChange={() => setPcpForm(f => ({ ...f, pcp_status: opt.value }))} className="cursor-pointer" />
              <Label htmlFor={`pcp_edit_${opt.value}`} className="text-sm cursor-pointer">{opt.label}</Label>
            </div>
          ))}
        </div>
      </div>
      {pcpForm.pcp_status === "cheema" && (
        <>
          <div>
            <Label>Appointment Date</Label>
            <Input type="date" value={pcpForm.cheema_appt_date} onChange={e => setPcpForm(f => ({ ...f, cheema_appt_date: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Appointment Time</Label>
            <Input type="time" value={pcpForm.cheema_appt_time} onChange={e => setPcpForm(f => ({ ...f, cheema_appt_time: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>PCP Address</Label>
            <Input placeholder="123 Main St, Sacramento, CA 95814" value={pcpForm.pcp_address} onChange={e => setPcpForm(f => ({ ...f, pcp_address: e.target.value }))} className="mt-1" />
          </div>
        </>
      )}
      {pcpForm.pcp_status === "existing" && (
        <>
          <div>
            <Label>PCP Name</Label>
            <Input placeholder="Dr. Jane Smith" value={pcpForm.current_pcp_name} onChange={e => setPcpForm(f => ({ ...f, current_pcp_name: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>PCP Phone</Label>
            <Input placeholder="(916) 555-1234" value={pcpForm.current_pcp_phone} onChange={e => setPcpForm(f => ({ ...f, current_pcp_phone: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>PCP Address</Label>
            <Input placeholder="123 Main St, Sacramento, CA 95814" value={pcpForm.pcp_address} onChange={e => setPcpForm(f => ({ ...f, pcp_address: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Appointment Date</Label>
            <Input type="date" value={pcpForm.pcp_appointment_date} onChange={e => setPcpForm(f => ({ ...f, pcp_appointment_date: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Appointment Time</Label>
            <Input type="time" value={pcpForm.pcp_appointment_time} onChange={e => setPcpForm(f => ({ ...f, pcp_appointment_time: e.target.value }))} className="mt-1" />
          </div>
        </>
      )}
      {pcpForm.pcp_status === "override" && (
        <>
          <div>
            <Label>Bypass Reason Category <span className="text-destructive">*</span></Label>
            <select
              value={pcpForm.pcp_override_reason_category || ""}
              onChange={e => setPcpForm(f => ({ ...f, pcp_override_reason_category: e.target.value }))}
              className="mt-1 w-full border rounded-md h-9 px-2 text-sm bg-white"
            >
              <option value="">— Select a category —</option>
              <option value="hospice">Hospice</option>
              <option value="external_doctor">External doctor</option>
              <option value="family_declined">Family declined</option>
              <option value="resident_refused">Resident refused</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <Textarea
              placeholder="Additional context for the bypass…"
              value={pcpForm.pcp_override_reason}
              onChange={e => setPcpForm(f => ({ ...f, pcp_override_reason: e.target.value }))}
              className="mt-1 min-h-[72px]"
            />
          </div>
          <div>
            <Label>Bypass Expires (optional)</Label>
            <Input
              type="date"
              value={pcpForm.pcp_override_expires_at || ""}
              onChange={e => setPcpForm(f => ({ ...f, pcp_override_expires_at: e.target.value }))}
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">Leave blank for permanent. If set, the system auto-resolves and re-evaluates after this date.</p>
          </div>
        </>
      )}
      {pcpForm.pcp_status === PCP_STATUS_MEDICARE && (
        <>
          <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-md p-3">{MEDICARE_PCP_NOTE}</p>
          <p className="text-sm font-medium">Chosen doctor (optional)</p>
          <div>
            <Label>Doctor Name</Label>
            <Input placeholder="Dr. Jane Smith" value={pcpForm.current_pcp_name} onChange={e => setPcpForm(f => ({ ...f, current_pcp_name: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Doctor Phone</Label>
            <Input placeholder="(916) 555-1234" value={pcpForm.current_pcp_phone} onChange={e => setPcpForm(f => ({ ...f, current_pcp_phone: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Doctor Address</Label>
            <Input placeholder="123 Main St, Sacramento, CA 95814" value={pcpForm.pcp_address} onChange={e => setPcpForm(f => ({ ...f, pcp_address: e.target.value }))} className="mt-1" />
          </div>
          {hasNotesColumn && (
            <div>
              <Label>Notes (optional)</Label>
              <Textarea placeholder="Prior PCP information or other notes" value={pcpForm.pcp_notes || ""} onChange={e => setPcpForm(f => ({ ...f, pcp_notes: e.target.value }))} className="mt-1" rows={3} />
            </div>
          )}
        </>
      )}
      {pcpForm.pcp_status === "unknown" && (
        <p className="text-xs text-slate-700 bg-slate-50 border border-slate-300 rounded-md p-3">
          PCP status will be marked as unknown. An alert will remain open until a status is recorded.
        </p>
      )}
    </div>
  );
}
