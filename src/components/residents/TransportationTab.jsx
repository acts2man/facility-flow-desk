import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { todayLA } from "@/lib/dateLA";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import PCPSection from "@/components/residents/PCPSection";
import DentistSection from "@/components/residents/DentistSection";
import LanguageMobilitySection from "@/components/residents/LanguageMobilitySection";
import RideDestinationFields from "@/components/residents/RideDestinationFields";
import TransportPayerDialog from "@/components/residents/TransportPayerDialog";
import DeleteRideDialog from "@/components/residents/DeleteRideDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/use-toast";
import { Pencil, Trash2, Upload, Copy, Stethoscope, AlertTriangle, CheckCircle2, Ambulance } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { format } from "date-fns";
import { hasPermission } from "@/lib/permissions";
import { PCS_ROUTES } from "@/lib/transportationRoutes";
import {
  TRANSPORT_TYPE_MOTIVECARE, TRANSPORT_TYPE_PRIVATE, TRANSPORT_TYPE_FAMILY,
  transportType, isPrivateAppointment, isFamilyAppointment,
  needsModivcareNoticeWarning, MODIVCARE_NOTICE_WARNING,
} from "@/lib/transportationType";
import { exportCSV } from "@/lib/reportExporters";
import { buildTransportRidesCsv } from "@/lib/transportRidesCsvModel";
import PrescheduledPill from "@/components/residents/PrescheduledPill";
import TransportRideDriverFields from "@/components/residents/TransportRideDriverFields";
import TransportDriverRatesDialog from "@/components/residents/TransportDriverRatesDialog";
import StorageLink from "@/components/ui/StorageLink";
import AddAppointmentButton from "@/components/transportation/AddAppointmentButton";
import {
  CATEGORY_MEDICAL, CATEGORY_OTHER, OTHER_SUBTYPES, EMPTY_RIDE_FORM, PAYOUT_STATUS_BADGE,
  rideCategoryLabel, rideDriverName, rideFormError, buildRidePayload, rideFormFromRecord, usesDriver, rideProvider,
  payerLabel, ridesNeedingPayer, isHomeCovered, ridesToRecover, amountToRecover,
} from "@/lib/transportRides";

// ── Enums (mirror the ResidentTransportation Base44 schema) ──────────────────
const TRANSPORT_MODES = [
  { value: "ambulatory",        label: "Ambulatory (no PCS)" },
  { value: "wheelchair_van",    label: "Wheelchair van" },
  { value: "gurney_litter_van", label: "Gurney / litter van" },
  { value: "ambulance_bls",     label: "Ambulance — BLS" },
  { value: "ambulance_als",     label: "Ambulance — ALS" },
  { value: "ambulance_sct",     label: "Ambulance — SCT" },
  { value: "air_transport",     label: "Air transport" },
];
const TRANSPORT_MODE_LABEL = Object.fromEntries(TRANSPORT_MODES.map(m => [m.value, m.label]));

const AMBULATORY_OPTIONS = [
  { value: "ambulatory",     label: "Ambulatory" },
  { value: "non_ambulatory", label: "Non-ambulatory (requires PCS)" },
];

const STATUS_OPTIONS = [
  { value: "scheduled", label: "Scheduled" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];
const STATUS_COLORS = {
  scheduled: "bg-blue-100 text-blue-700",
  completed: "bg-emerald-100 text-emerald-700",
  cancelled: "bg-gray-100 text-gray-600",
};

const SUBMISSION_METHODS = [
  { value: "email", label: "Email" },
  { value: "fax",   label: "Fax" },
];

const PLAN_OPTIONS = [
  { value: "anthem",      label: "Anthem Blue Cross (Medi-Cal)" },
  { value: "health_net",  label: "Health Net (Medi-Cal)" },
];

// PCS workflow steps used for the progress badge / checklist on the card.
const PCS_STEPS = [
  ["eligibility_checked", "Eligibility checked"],
  ["pcs_form_filled",     "PCS form filled"],
  ["pcs_sent_to_pcp",     "Sent to PCP"],
  ["pcs_audited",         "Audited"],
  ["pcs_submitted",       "Submitted"],
  ["pcs_called_24h",      "24h confirmation call"],
  ["pcs_processed",       "Processed"],
];

const EMPTY_FORM = {
  // Ride fields (category, driver, hours, mileage, override) — see transportRides.js.
  ...EMPTY_RIDE_FORM,
  // Appointment type. 'motivecare' (default) keeps every field below; 'private'
  // uses only company / date / time / location (destination column).
  transport_type: TRANSPORT_TYPE_MOTIVECARE,
  private_company: "",
  private_company_other: "",
  appointment_date: "",
  appointment_time: "",
  destination: "",
  purpose: "",
  pcp_appointment_note: "",
  eligibility_checked: false,
  ambulatory_status: "ambulatory",
  transport_mode: "ambulatory",
  overseer_notified: false,
  status: "scheduled",
  notes: "",
  // PCS sub-process
  pcs_plan: "",
  pcs_on_file: false,
  pcs_on_file_expiration: "",
  pcs_form_filled: false,
  pcs_form_file_url: "",
  pcs_form_uploaded_at: "",
  pcs_form_filename: "",
  pcs_sent_to_pcp: false,
  pcs_audited: false,
  pcs_submitted: false,
  pcs_submission_method: "",
  pcs_called_24h: false,
  pcs_followup_date: "",   // date picker — NEVER auto-set
  pcs_processed: false,
};

// Modivcare's 6-business-day notice is a soft warning only (owner rule
// 2026-12-23): no date floor, no save block. See needsModivcareNoticeWarning.
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Derive the default PCS plan from the resident's primary insurance policy.
function derivePlan(policies) {
  if (!policies?.length) return "";
  const primary = policies.find(p => p.is_primary) || policies[0];
  if (primary?.policy_name === "Anthem Blue Cross (Medi-Cal)") return "anthem";
  if (primary?.policy_name === "Health Net (Medi-Cal)") return "health_net";
  // Scan all policies in case the primary flag isn't set on the Medi-Cal one
  if (policies.some(p => p.policy_name === "Anthem Blue Cross (Medi-Cal)")) return "anthem";
  if (policies.some(p => p.policy_name === "Health Net (Medi-Cal)")) return "health_net";
  return "";
}

// Medicare with no qualifying Medi-Cal plan → Modivcare ineligible (soft warn).
function isMedicareOnly(policies) {
  if (!policies?.length) return false;
  const hasMedicare = policies.some(p => p.policy_name === "Medicare");
  const hasMediCal = policies.some(p =>
    p.policy_name === "Anthem Blue Cross (Medi-Cal)" || p.policy_name === "Health Net (Medi-Cal)");
  return hasMedicare && !hasMediCal;
}

// Shared PCS-on-file validity logic — used by BOTH the read-only appointment
// card and the add/edit dialog so the two views stay consistent. A PCS form is
// valid up to a year from the provider's signature; an empty expiration means
// "on file, date unknown" → treated as still valid. Accepts either a form-state
// object or a saved appointment record (same field names).
function pcsOnFileState(record) {
  const today = format(new Date(), "yyyy-MM-dd");
  const onFileExpired = !!record?.pcs_on_file && !!record?.pcs_on_file_expiration && record.pcs_on_file_expiration < today;
  const onFileValid = !!record?.pcs_on_file && !onFileExpired;
  return { onFileValid, onFileExpired };
}

export default function TransportationTab({ residentId, resident }) {
  const { user, functionalRole } = useAuth();
  const canManageTransportation = hasPermission(functionalRole, user?.role, "manage_transportation");
  const qc = useQueryClient();
  const { toast } = useToast();

  const [dialogOpen, setDialogOpen] = useState(false);
  // The ride whose trash icon was tapped; nothing is deleted until "Delete ride" is pressed in DeleteRideDialog.
  const [rideToDelete, setRideToDelete] = useState(null);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [zipDraft, setZipDraft] = useState("");
  const [zipEditing, setZipEditing] = useState(false);
  const [medicareAck, setMedicareAck] = useState(false);       // acknowledged this session
  const [medicareModalOpen, setMedicareModalOpen] = useState(false);
  const [uploading, setUploading] = useState(false);

  const { data: appointments = [], isLoading } = useQuery({
    queryKey: ["transportation-appointments", residentId],
    queryFn: () => base44.entities.ResidentTransportation.filter({ resident_id: residentId }, "-appointment_date"),
    enabled: !!residentId,
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["transportation-profile", residentId],
    queryFn: () => base44.entities.ResidentTransportationProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const profile = profiles[0] || null;

  const { data: policies = [] } = useQuery({
    queryKey: ["insurance-policies", residentId],
    queryFn: () => base44.entities.InsurancePolicy.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Drivers + their editable rates (transport_driver). Readable by every
  // signed-in user; inactive drivers stay in the map so old rides still name them.
  const { data: drivers = [] } = useQuery({
    queryKey: ["transport-drivers"],
    queryFn: () => base44.entities.TransportDriver.list("sort_order"),
  });
  const driversById = Object.fromEntries(drivers.map(d => [d.id, d]));
  const activeDrivers = drivers.filter(d => d.active !== false);
  const formDriver = form.driver_id ? driversById[form.driver_id] || null : null;
  const canEditRates = user?.role === "admin" || hasPermission(functionalRole, user?.role, "manage_gl");
  const [ratesOpen, setRatesOpen] = useState(false);
  // "Who is paying?" — required right after a save that leaves the ride with
  // no payer; optional (Cancel allowed) when changing it from a card.
  const [payerRide, setPayerRide] = useState(null);
  const [payerRequired, setPayerRequired] = useState(false);
  const refreshRidesAndPni = () => {
    qc.invalidateQueries({ queryKey: ["transportation-appointments", residentId] });
    // The database adds / changes / removes the PNI charge; refresh the PNI tab.
    qc.invalidateQueries({ queryKey: ["pni-transactions", residentId] });
    qc.invalidateQueries({ queryKey: ["pni-outstanding-row", residentId] });
  };
  // TKT-01086: mark a home-covered ride's charge recovered (or undo it). The
  // ride and its amount are left as they are.
  const recoverRide = useMutation({
    mutationFn: ({ id, recovered }) => base44.entities.ResidentTransportation.update(id, {
      covered_recovered_on: recovered ? todayLA() : null,
    }),
    onSuccess: (_d, { recovered }) => {
      refreshRidesAndPni();
      toast({ title: recovered ? "Marked recovered" : "Back on the to-recover total" });
    },
    onError: (err) => toast({ title: "Could not save", description: err?.message, variant: "destructive" }),
  });
  const handlePayerSaved = (saved) => {
    setPayerRide(null);
    setPayerRequired(false);
    refreshRidesAndPni();
    const total = saved?.ride_total != null ? USD.format(Number(saved.ride_total)) : "";
    if (saved?.who_pays === "resident_rp" && saved?.resident_pay_method === "backbill") {
      toast({ title: "Payer saved", description: `${total} charged to the resident's PNI account (dated ${saved.appointment_date}). Nothing was added to rent / invoices.` });
    } else {
      toast({ title: "Payer saved", description: payerLabel(saved) });
    }
  };

  // Destination pre-fill from the resident's PCP (Medical) or dentist (Other →
  // Dental). New rides only — an edited ride keeps the destination it was saved
  // with. Fields the user typed over are never replaced: only empty fields, or
  // fields still holding the previous pre-fill (when Medical ↔ Dental flips).
  const provider = rideProvider(resident, form);
  const lastPrefill = useRef(null);
  useEffect(() => {
    if (!dialogOpen) { lastPrefill.current = null; return; }
    if (editing || !provider || provider.missing) return;
    setForm(f => {
      const prev = lastPrefill.current;
      const untouched = (key, prevVal) => !f[key] || (prev && f[key] === prevVal);
      if (!untouched("destination", prev?.name) || !untouched("destination_address", prev?.address)
          || !untouched("destination_phone", prev?.phone)) return f;
      lastPrefill.current = { name: provider.name, address: provider.address, phone: provider.phone };
      return { ...f, destination: provider.name, destination_address: provider.address, destination_phone: provider.phone };
    });
    // Re-run only when the provider in play changes, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogOpen, editing, provider?.kind, provider?.name, provider?.address, provider?.phone]);

  const derivedPlan = derivePlan(policies);
  const medicareOnly = isMedicareOnly(policies);

  // ── Profile (1:1 config) — create-if-missing on first save ────────────────
  const saveZipMutation = useMutation({
    mutationFn: async (zip) => {
      const payload = { resident_id: residentId, motivcare_zip_on_record: zip || undefined };
      if (profile) return base44.entities.ResidentTransportationProfile.update(profile.id, payload);
      return base44.entities.ResidentTransportationProfile.create(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transportation-profile", residentId] });
      setZipEditing(false);
      toast({ title: "Modivcare ZIP saved" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const saveMutation = useMutation({
    mutationFn: async (formData) => {
      const type = transportType(formData);

      if (!formData.appointment_date) {
        throw new Error("Appointment date is required.");
      }
      // No drivers loaded = the rides migration is not live yet: Modivcare
      // saves exactly as before; driver rides cannot be saved.
      const ridesLive = drivers.length > 0;
      if (!ridesLive && usesDriver(formData)) {
        throw new Error("Rides with our drivers need a database update that is not live yet. Modivcare appointments still save.");
      }
      const driver = formData.driver_id ? driversById[formData.driver_id] || null : null;
      if (ridesLive) {
        const rideError = rideFormError(formData, driver, editing);
        if (rideError) throw new Error(rideError);
      }
      const ridePayload = ridesLive ? buildRidePayload(formData, driver, editing) : {};

      // ── Family / responsible party appointment ───────────────────────────
      // A reminder only: the resident is ready for pickup. No driver, pay,
      // charge or Modivcare fields. The day-before / day-after overseer tasks
      // are made by the database trigger exactly as for any appointment.
      if (type === TRANSPORT_TYPE_FAMILY) {
        if (!ridesLive) throw new Error("Family appointments need a database update that is not live yet.");
        const payload = {
          resident_id: residentId,
          transport_type: TRANSPORT_TYPE_FAMILY,
          private_company: null,
          private_company_other: null,
          appointment_date: formData.appointment_date,
          appointment_time: formData.appointment_time || null,
          destination: formData.destination?.trim() || null,
          purpose: formData.purpose?.trim() || null,
          pcp_appointment_note: formData.appointment_category === CATEGORY_OTHER ? null : (formData.pcp_appointment_note?.trim() || null),
          status: formData.status || "scheduled",
          notes: formData.notes?.trim() || null,
          ...ridePayload,
          ambulatory_status: null,
          transport_mode: null,
          eligibility_checked: false,
          overseer_notified: false,
          overseer_notified_at: null,
          prescheduled_6_days: false,
          scheduled_on: null,
          pcs_required: false,
        };
        try {
          return editing
            ? await base44.entities.ResidentTransportation.update(editing.id, payload)
            : await base44.entities.ResidentTransportation.create(payload);
        } catch (err) {
          if (/who_pays_check|family/.test(err?.message || "")) {
            throw new Error("Family appointments need a database update that is not live yet.");
          }
          throw err;
        }
      }

      // ── Private company appointment ──────────────────────────────────────
      // Stores ONLY company / date / time / location. No Modivcare fields are
      // sent, and the Modivcare-only columns are written as null/default so a
      // private row never inherits the "ambulatory" defaults from EMPTY_FORM.
      // No date floor: private rides have no 6-day minimum.
      if (type === TRANSPORT_TYPE_PRIVATE) {
        const payload = {
          resident_id: residentId,
          transport_type: TRANSPORT_TYPE_PRIVATE,
          // The driver (transport_driver) replaces the old company picker. The
          // legacy company columns are cleared once a driver is chosen.
          private_company: null,
          private_company_other: null,
          appointment_date: formData.appointment_date,
          appointment_time: formData.appointment_time || null,
          destination: formData.destination?.trim() || null,   // "Location" in the private form
          purpose: formData.purpose?.trim() || null,
          pcp_appointment_note: formData.pcp_appointment_note?.trim() || null,
          status: formData.status || "scheduled",
          notes: formData.notes?.trim() || null,
          ...ridePayload,
          // Modivcare-only columns: explicit null/default, never the form defaults.
          ambulatory_status: null,
          transport_mode: null,
          eligibility_checked: false,
          overseer_notified: false,
          overseer_notified_at: null,
          prescheduled_6_days: false,
          scheduled_on: null,
          pcs_required: false,
        };
        try {
          return editing
            ? await base44.entities.ResidentTransportation.update(editing.id, payload)
            : await base44.entities.ResidentTransportation.create(payload);
        } catch (err) {
          // The transport_type / private_company columns ship in a separate
          // migration (CLAUDE.md §11: frontend can go live before the schema).
          // PostgREST reports a missing column as PGRST204.
          if (err?.code === "PGRST204" || /transport_type|private_company|driver_id|appointment_category/.test(err?.message || "")) {
            throw new Error("Rides with our drivers need a database update that is not live yet. Modivcare appointments still save.");
          }
          throw err;
        }
      }

      // ── Modivcare appointment ────────────────────────────────────────────
      // No date floor (owner rule 2026-12-23): the form shows a soft warning
      // when the date is fewer than 6 business days out, and the save proceeds.

      // Transport-mode ↔ ambulatory-status consistency guard. A non-ambulatory
      // appointment must carry a specific (non-"ambulatory") transport mode.
      if (formData.ambulatory_status === "non_ambulatory" &&
          (formData.transport_mode === "ambulatory" || !formData.transport_mode)) {
        throw new Error("Non-ambulatory appointments require a specific transport mode (wheelchair, gurney, ambulance, or air).");
      }

      const pcsRequired = formData.ambulatory_status === "non_ambulatory";

      // Stamp overseer_notified_at when the flag flips on; clear when off.
      let overseerNotifiedAt;
      if (formData.overseer_notified) {
        overseerNotifiedAt = editing?.overseer_notified && editing?.overseer_notified_at
          ? editing.overseer_notified_at
          : new Date().toISOString();
      } else {
        overseerNotifiedAt = undefined;
      }

      const payload = {
        resident_id: residentId,
        appointment_date: formData.appointment_date || undefined,
        appointment_time: formData.appointment_time || undefined,
        destination: formData.destination || undefined,
        purpose: formData.purpose || undefined,
        pcp_appointment_note: formData.appointment_category === CATEGORY_OTHER ? null : (formData.pcp_appointment_note || undefined),
        eligibility_checked: formData.eligibility_checked,
        ambulatory_status: formData.ambulatory_status,
        transport_mode: formData.transport_mode,
        overseer_notified: formData.overseer_notified,
        overseer_notified_at: overseerNotifiedAt,
        status: formData.status,
        notes: formData.notes || undefined,
        // prescheduled_6_days / scheduled_on are no longer asked (owner rule
        // 2026-12-23) and are left out, so values already saved stay as they are.
        // PCS sub-process — pcs_required is derived, never user-entered
        pcs_required: pcsRequired,
        pcs_plan: pcsRequired ? (formData.pcs_plan || undefined) : undefined,
        pcs_on_file: formData.pcs_on_file,
        pcs_on_file_expiration: formData.pcs_on_file_expiration || undefined,
        pcs_form_filled: formData.pcs_form_filled,
        pcs_form_file_url: formData.pcs_form_file_url || undefined,
        pcs_form_uploaded_at: formData.pcs_form_uploaded_at || undefined,
        pcs_sent_to_pcp: formData.pcs_sent_to_pcp,
        pcs_audited: formData.pcs_audited,
        pcs_submitted: formData.pcs_submitted,
        pcs_submission_method: formData.pcs_submission_method || undefined,
        pcs_called_24h: formData.pcs_called_24h,
        pcs_followup_date: formData.pcs_followup_date || undefined,
        pcs_processed: formData.pcs_processed,
      };
      // Category columns ship in 20261013171758; until that migration is live,
      // a Modivcare save must not send them (PostgREST rejects unknown columns).
      if (ridesLive) payload.transport_type = TRANSPORT_TYPE_MOTIVECARE;
      Object.assign(payload, ridePayload);

      const saved = editing
        ? await base44.entities.ResidentTransportation.update(editing.id, payload)
        : await base44.entities.ResidentTransportation.create(payload);

      // Mirror the PCS form into ResidentDocument at SAVE time (not attach
      // time) so cancelling the dialog never leaves an orphaned doc row.
      // Dedup: only create if no pcs_form row already points at this file
      // (guards against duplicates on re-save / edit).
      if (formData.pcs_form_file_url) {
        const existing = await base44.entities.ResidentDocument.filter({
          resident_id: residentId,
          document_type: "pcs_form",
          file_url: formData.pcs_form_file_url,
        });
        if (!existing?.length) {
          await base44.entities.ResidentDocument.create({
            resident_id: residentId,
            document_type: "pcs_form",
            document_name: `PCS Form — ${formData.pcs_form_filename || "appointment"}`,
            file_url: formData.pcs_form_file_url,
            uploaded_at: formData.pcs_form_uploaded_at || new Date().toISOString(),
            uploaded_by: user?.id,
          });
        }
      }
      return saved;
    },
    onSuccess: (saved) => {
      refreshRidesAndPni();
      setDialogOpen(false);
      setEditing(null);
      setForm(EMPTY_FORM);
      toast({ title: editing ? "Appointment updated" : "Appointment added" });
      // First save (or any save that still has no payer): the required
      // "Who is paying?" question. Not for cancelled rides.
      if (drivers.length > 0 && saved?.id && !saved.who_pays && saved.status !== "cancelled") {
        setPayerRequired(true);
        setPayerRide(saved);
      }
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.ResidentTransportation.delete(id),
    onSuccess: () => {
      // A backbilled ride's PNI charge is removed by the database with it.
      refreshRidesAndPni();
      toast({ title: "Appointment removed" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleNew = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, pcs_plan: derivedPlan });
    if (medicareOnly && !medicareAck) {
      setMedicareModalOpen(true);   // gate the dialog behind acknowledgment
    } else {
      setDialogOpen(true);
    }
  };

  const handleEdit = (appt) => {
    setEditing(appt);
    setForm({
      ...rideFormFromRecord(appt),
      // Saved type wins; the type cannot be switched on an existing row.
      transport_type: transportType(appt),
      private_company: appt.private_company || "",
      private_company_other: appt.private_company_other || "",
      appointment_date: appt.appointment_date || "",
      appointment_time: appt.appointment_time || "",
      destination: appt.destination || "",
      purpose: appt.purpose || "",
      pcp_appointment_note: appt.pcp_appointment_note || "",
      eligibility_checked: appt.eligibility_checked || false,
      ambulatory_status: appt.ambulatory_status || "ambulatory",
      transport_mode: appt.transport_mode || "ambulatory",
      overseer_notified: appt.overseer_notified || false,
      status: appt.status || "scheduled",
      notes: appt.notes || "",
      pcs_plan: appt.pcs_plan || derivedPlan || "",
      pcs_on_file: appt.pcs_on_file || false,
      pcs_on_file_expiration: appt.pcs_on_file_expiration || "",
      pcs_form_filled: appt.pcs_form_filled || false,
      pcs_form_file_url: appt.pcs_form_file_url || "",
      pcs_form_uploaded_at: appt.pcs_form_uploaded_at || "",
      pcs_form_filename: "",
      pcs_sent_to_pcp: appt.pcs_sent_to_pcp || false,
      pcs_audited: appt.pcs_audited || false,
      pcs_submitted: appt.pcs_submitted || false,
      pcs_submission_method: appt.pcs_submission_method || "",
      pcs_called_24h: appt.pcs_called_24h || false,
      pcs_followup_date: appt.pcs_followup_date || "",
      pcs_processed: appt.pcs_processed || false,
    });
    setDialogOpen(true);
  };


  // ── PCS form upload — Supabase via uploadResidentDocument + Documents mirror
  const handlePcsUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      toast({ title: "File too large", description: "Maximum file size is 25 MB.", variant: "destructive" });
      e.target.value = "";
      return;
    }
    setUploading(true);
    try {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload returned no URL");
      const publicUrl = up.file_url;
      const now = new Date().toISOString();
      // NOTE: the ResidentDocument "pcs_form" mirror row is intentionally NOT
      // created here. It is created at appointment SAVE time (in saveMutation)
      // so cancelling the dialog never leaves an orphaned doc row. An orphaned
      // file in Supabase storage on cancel is acceptable (not staff-visible).
      setForm(f => ({ ...f, pcs_form_file_url: publicUrl, pcs_form_uploaded_at: now, pcs_form_filled: true, pcs_form_filename: file.name }));
      toast({ title: "PCS form uploaded" });
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const copyToClipboard = (text, label) => {
    navigator.clipboard?.writeText(text);
    toast({ title: `${label} copied` });
  };

  if (isLoading) {
    return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  return (
    <div className="space-y-4">
      <DeleteRideDialog
        ride={rideToDelete}
        resident={resident}
        onConfirm={(ride) => deleteMutation.mutate(ride.id)}
        onClose={() => setRideToDelete(null)}
      />

      {/* ── PCP (moved here from ResidentOverviewCard — PCP & Transportation) ── */}
      <PCPSection
        resident={resident}
        onUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })}
      />

      {/* ── Dentist (directly under the PCP block) ───────────────────────── */}
      <DentistSection
        resident={resident}
        onUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })}
      />

      {/* ── Language read + ambulatory status (feeds the LIC 9020A roster) ── */}
      <LanguageMobilitySection
        resident={resident}
        onUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })}
      />

      {/* ── Transportation Profile (per-resident 1:1 config) ──────────────── */}
      <Card className="border-sky-200 bg-sky-50/40">
        <CardContent className="pt-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <p className="text-sm font-semibold text-sky-900">Modivcare ZIP on Record</p>
              <p className="text-xs text-muted-foreground">
                The ZIP Modivcare has on file for this resident — may differ from the home address ZIP.
              </p>
            </div>
            {!zipEditing ? (
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{profile?.motivcare_zip_on_record || "— not set —"}</span>
                {canManageTransportation && (
                  <Button size="sm" variant="outline" className="h-7 text-xs"
                    onClick={() => { setZipDraft(profile?.motivcare_zip_on_record || ""); setZipEditing(true); }}>
                    <Pencil className="w-3 h-3 mr-1" />Edit
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input className="h-8 w-32" value={zipDraft} onChange={e => setZipDraft(e.target.value)} placeholder="ZIP" />
                <Button size="sm" className="h-8 text-xs" onClick={() => saveZipMutation.mutate(zipDraft)} disabled={saveZipMutation.isPending}>
                  Save
                </Button>
                <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setZipEditing(false)}>Cancel</Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-between items-center flex-wrap gap-2">
        <h3 className="text-base font-semibold text-foreground">Transportation Appointments</h3>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={appointments.length === 0}
            onClick={() => exportCSV({
              filename: `transportation-rides-${new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })}`,
              ...buildTransportRidesCsv(appointments, driversById),
            })}>
            Export CSV
          </Button>
          {canEditRates && drivers.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setRatesOpen(true)}>Driver rates</Button>
          )}
          {canManageTransportation && (
            <AddAppointmentButton onAdd={handleNew} />
          )}
        </div>
      </div>

      {medicareOnly && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
          <p className="text-xs text-amber-800">
            This resident is on Medicare with no qualifying Medi-Cal plan. Medicare does not qualify for Modivcare —
            enroll in Medi-Cal first (see the Insurance tab).
          </p>
        </div>
      )}

      {ridesNeedingPayer(appointments).length > 0 && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 flex items-start gap-2" role="alert">
          <AlertTriangle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
          <p className="text-xs text-red-800">
            <span className="font-semibold">Payer not set</span> on {ridesNeedingPayer(appointments).length} ride
            {ridesNeedingPayer(appointments).length === 1 ? "" : "s"}. Use "Set payer" on the ride below — until then it can't be
            charged to the resident or paid to the driver.
          </p>
        </div>
      )}

      {appointments.length === 0 && (
        <div className="text-center py-10 text-muted-foreground text-sm border rounded-lg">
          No transportation appointments on file.
        </div>
      )}

      {/* TKT-01086: rides the home is covering for a resident with no PNI
          account, kept apart so the amount to recover is visible. */}
      {ridesToRecover(appointments).length > 0 && (
        <div className="rounded-lg border border-violet-300 bg-violet-50 px-4 py-2 text-xs text-violet-900">
          <span className="font-semibold">Home is covering {USD.format(amountToRecover(appointments))}</span> on{" "}
          {ridesToRecover(appointments).length} ride{ridesToRecover(appointments).length === 1 ? "" : "s"}, still to recover.
          Mark each ride recovered once the money comes in.
        </div>
      )}

      {[
        { key: "home", title: "Home is covering (no PNI account)", rides: appointments.filter(isHomeCovered) },
        { key: "rest", title: appointments.some(isHomeCovered) ? "Other rides" : null, rides: appointments.filter(a => !isHomeCovered(a)) },
      ].filter(g => g.rides.length > 0).map(group => (
      <div key={group.key} className="space-y-2">
        {group.title && <h4 className="text-sm font-semibold text-muted-foreground">{group.title}</h4>}
      <div className="grid gap-4">
        {group.rides.map((appt) => {
          const isPrivate = isPrivateAppointment(appt);
          const isFamily = isFamilyAppointment(appt);
          const pcsDone = PCS_STEPS.filter(([k]) => appt[k]).length;
          const { onFileValid, onFileExpired } = pcsOnFileState(appt);
          return (
            <Card key={appt.id} className="border">
              <CardHeader className="pb-2 flex flex-row items-start justify-between">
                <div className="flex items-center gap-2 flex-wrap">
                  <CardTitle className="text-base flex items-center gap-1.5">
                    <Ambulance className="w-4 h-4 text-sky-700" />
                    {appt.appointment_date
                      ? format(new Date(appt.appointment_date + "T12:00:00"), "MMM d, yyyy")
                      : "No date"}
                    {appt.appointment_time ? ` · ${appt.appointment_time}` : ""}
                  </CardTitle>
                  {appt.appointment_category && (
                    <Badge className="bg-sky-50 text-sky-800 border border-sky-200 text-xs">{rideCategoryLabel(appt)}</Badge>
                  )}
                  {isFamily ? (
                    <Badge className="bg-teal-50 text-teal-800 border border-teal-200 text-xs">
                      Family / responsible party driving · reminder only
                    </Badge>
                  ) : isPrivate ? (
                    // Ride with one of our drivers (or a legacy private company):
                    // name only. No transport-mode, ambulatory or pre-scheduled
                    // badges — those are Modivcare concepts.
                    <Badge className="bg-amber-50 text-amber-800 border border-amber-200 text-xs">
                      {appt.driver_id ? "Driver" : "Private"} · {rideDriverName(appt, driversById) || "—"}
                    </Badge>
                  ) : (
                    <>
                      <Badge className="bg-slate-100 text-slate-700 text-xs">{TRANSPORT_MODE_LABEL[appt.transport_mode] || appt.transport_mode}</Badge>
                      <Badge className={`text-xs ${appt.ambulatory_status === "non_ambulatory" ? "bg-purple-100 text-purple-700" : "bg-gray-100 text-gray-600"}`}>
                        {appt.ambulatory_status === "non_ambulatory" ? "Non-ambulatory" : "Ambulatory"}
                      </Badge>
                    </>
                  )}
                  <Badge className={`text-xs ${STATUS_COLORS[appt.status] || ""}`}>
                    {STATUS_OPTIONS.find(s => s.value === appt.status)?.label || appt.status}
                  </Badge>
                  {!isPrivate && !isFamily && <PrescheduledPill appt={appt} />}
                  {appt.driver_id && appt.who_pays === "resident_rp" && appt.resident_pay_method === "backbill" && appt.ride_total != null && (
                    <Badge className="bg-white text-foreground border text-xs">
                      Resident charge {USD.format(Number(appt.ride_total))}
                      {appt.status !== "completed" && appt.status !== "cancelled" && !appt.contractor_payment_id && !appt.pni_transaction_id && Number(appt.ride_total) > 0 ? " (charged after the ride is marked completed)" : ""}
                    </Badge>
                  )}
                  {appt.driver_id && appt.payout_amount != null && (appt.who_pays === "llc" || (appt.who_pays === "resident_rp" && appt.resident_pay_method === "backbill")) && (
                    <Badge className="bg-white text-foreground border text-xs">
                      {Number(appt.payout_amount) > 0 ? `Driver pay ${USD.format(Number(appt.payout_amount))}` : "Driver not paid"}
                    </Badge>
                  )}
                  {appt.who_pays && !isFamily && (
                    <Badge className="bg-slate-50 text-slate-700 border text-xs">Paid by {payerLabel(appt)}</Badge>
                  )}
                  {isHomeCovered(appt) && appt.covered_charge != null && (
                    <Badge className={`text-xs ${appt.covered_recovered_on ? "bg-emerald-100 text-emerald-700" : "bg-violet-100 text-violet-800"}`}>
                      {USD.format(Number(appt.covered_charge))} {appt.covered_recovered_on
                        ? `recovered ${format(new Date(appt.covered_recovered_on + "T12:00:00"), "MMM d")}`
                        : "to recover"}
                    </Badge>
                  )}
                  {appt.driver_id && PAYOUT_STATUS_BADGE[appt.payout_status] && (
                    <Badge className={`text-xs ${PAYOUT_STATUS_BADGE[appt.payout_status].className}`}>
                      {PAYOUT_STATUS_BADGE[appt.payout_status].label}
                    </Badge>
                  )}
                  {appt.pcs_required && (onFileValid
                    ? <Badge className="bg-emerald-100 text-emerald-700 text-xs">PCS on file</Badge>
                    : <Badge className="bg-blue-100 text-blue-700 text-xs">PCS {pcsDone}/{PCS_STEPS.length}</Badge>
                  )}
                </div>
                {canManageTransportation && (
                  <div className="flex gap-1 items-center">
                    {drivers.length > 0 && !isFamily && appt.status !== "cancelled" && !appt.contractor_payment_id && (
                      <Button variant={appt.who_pays ? "ghost" : "destructive"} size="sm" className="h-7 text-xs"
                        onClick={() => { setPayerRequired(false); setPayerRide(appt); }}>
                        {appt.who_pays ? "Change payer" : "Set payer"}
                      </Button>
                    )}
                    {isHomeCovered(appt) && appt.status !== "cancelled" && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={recoverRide.isPending}
                        onClick={() => recoverRide.mutate({ id: appt.id, recovered: !appt.covered_recovered_on })}>
                        {appt.covered_recovered_on ? "Undo recovered" : "Mark recovered"}
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => handleEdit(appt)}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" aria-label="Delete this ride"
                      onClick={() => setRideToDelete(appt)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                )}
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {(appt.destination || appt.destination_address) && (
                    <div><p className="text-xs text-muted-foreground">Destination</p>
                      {appt.destination && <p className="font-medium">{appt.destination}</p>}
                      {appt.destination_address && <p className="text-xs">{appt.destination_address}</p>}
                      {appt.destination_phone && <p className="text-xs text-muted-foreground">{appt.destination_phone}</p>}
                    </div>
                  )}
                  {appt.purpose && (
                    <div><p className="text-xs text-muted-foreground">Purpose</p><p className="font-medium">{appt.purpose}</p></div>
                  )}
                  {appt.overseer_notified && (
                    <div><p className="text-xs text-muted-foreground">Overseer notified</p>
                      <p className="font-medium">{appt.overseer_notified_at ? format(new Date(appt.overseer_notified_at), "MMM d, yyyy") : "Yes"}</p></div>
                  )}
                </div>

                {appt.pcp_appointment_note && (
                  <div><p className="text-xs text-muted-foreground mb-0.5">PCP appointment note</p>
                    <p className="text-sm">{appt.pcp_appointment_note}</p></div>
                )}

                {/* PCP send target (read-only context from Resident PCP fields) */}
                {appt.pcs_required && (
                  <div className="rounded border border-violet-200 bg-violet-50/50 p-2 flex items-start gap-2">
                    <Stethoscope className="w-3.5 h-3.5 text-violet-700 mt-0.5 shrink-0" />
                    <div className="text-xs text-violet-900">
                      <span className="font-semibold">PCS sends to PCP: </span>
                      {resident?.current_pcp_name
                        ? <>{resident.current_pcp_name}{resident.current_pcp_phone ? ` · ${resident.current_pcp_phone}` : ""}</>
                        : resident?.pcp_status === "cheema"
                          ? "Cheema PCP (on file)"
                          : "No PCP on file — see resident overview"}
                    </div>
                  </div>
                )}

                {/* PCS already on file — mirrors the dialog's valid/expired logic */}
                {appt.pcs_required && onFileValid && (
                  <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    Valid PCS on file{appt.pcs_on_file_expiration ? ` until ${format(new Date(appt.pcs_on_file_expiration + "T12:00:00"), "MMM d, yyyy")}` : ""}
                  </p>
                )}
                {appt.pcs_required && onFileExpired && (
                  <p className="text-xs font-medium text-destructive flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    PCS on file expired {format(new Date(appt.pcs_on_file_expiration + "T12:00:00"), "MMM d, yyyy")} — new PCS required.
                  </p>
                )}

                {/* PCS checklist progress — suppressed when a valid PCS is on file */}
                {appt.pcs_required && !onFileValid && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {PCS_STEPS.map(([k, label]) => (
                      <div key={k} className="flex items-center gap-1.5 text-xs">
                        <CheckCircle2 className={`w-3.5 h-3.5 ${appt[k] ? "text-emerald-600" : "text-muted-foreground/30"}`} />
                        <span className={appt[k] ? "text-foreground" : "text-muted-foreground"}>{label}</span>
                      </div>
                    ))}
                  </div>
                )}

                {appt.pcs_required && appt.pcs_followup_date && (
                  <p className="text-xs text-muted-foreground">
                    Follow-up: <span className="font-medium text-foreground">{format(new Date(appt.pcs_followup_date + "T12:00:00"), "MMM d, yyyy")}</span>
                  </p>
                )}

                {appt.pcs_required && appt.pcs_form_file_url && (
                  <StorageLink value={appt.pcs_form_file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">
                    View attached PCS form
                  </StorageLink>
                )}

                {/* Read-only submission route reference — suppressed when a valid PCS is on file */}
                {appt.pcs_required && !onFileValid && appt.pcs_plan && (
                  <SubmissionRouteCard plan={appt.pcs_plan} onCopy={copyToClipboard} />
                )}

                {appt.notes && (
                  <div><p className="text-xs text-muted-foreground mb-1">Notes</p>
                    <p className="text-sm whitespace-pre-wrap bg-muted/30 rounded p-2">{appt.notes}</p></div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
      </div>
      ))}

      <TransportDriverRatesDialog open={ratesOpen} onOpenChange={setRatesOpen} drivers={drivers} />

      <TransportPayerDialog
        ride={payerRide}
        required={payerRequired}
        onDone={handlePayerSaved}
        onCancel={() => { if (!payerRequired) setPayerRide(null); }}
      />

      {/* ── Medicare acknowledgment modal ────────────────────────────────── */}
      <Dialog open={medicareModalOpen} onOpenChange={setMedicareModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600" />Medicare not eligible for Modivcare
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Medicare does not qualify for Modivcare. Please enroll the resident in Medi-Cal first — see the
            Insurance tab for setup steps — then proceed.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMedicareModalOpen(false)}>Cancel</Button>
            <Button onClick={() => { setMedicareAck(true); setMedicareModalOpen(false); setDialogOpen(true); }}>
              Acknowledge &amp; Proceed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Add / Edit Dialog ────────────────────────────────────────────── */}
      <Dialog open={dialogOpen} onOpenChange={(v) => { setDialogOpen(v); if (!v) { setEditing(null); setForm(EMPTY_FORM); } }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Appointment" : "Add Appointment"}</DialogTitle>
          </DialogHeader>
          {(() => {
            const isPrivateForm = transportType(form) === TRANSPORT_TYPE_PRIVATE;
            const isFamilyForm = transportType(form) === TRANSPORT_TYPE_FAMILY;
            // Soft Modivcare notice warning: only while the date is new or being
            // changed, never a block.
            const showNoticeWarning = !isPrivateForm && !isFamilyForm && !!form.appointment_date &&
              (!editing || form.appointment_date !== (editing.appointment_date || "")) &&
              needsModivcareNoticeWarning(form.appointment_date, todayLA());
            return (
          <div className="space-y-4">
            {/* ── Step 1: Medical or Other ─────────────────────────────────── */}
            {drivers.length > 0 && (
              <div>
                <Label>What is the appointment for? *</Label>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {[[CATEGORY_MEDICAL, "Medical"], [CATEGORY_OTHER, "Other"]].map(([value, label]) => {
                    const selected = form.appointment_category === value;
                    return (
                      <Button key={value} type="button" size="sm"
                        variant={selected ? "default" : "outline"}
                        aria-pressed={selected}
                        disabled={!!editing && !selected}
                        onClick={() => !editing && setForm(f => ({
                          ...f,
                          appointment_category: value,
                          // Other starts with our drivers, but staff can select Modivcare.
                          transport_type: value === CATEGORY_OTHER && value !== f.appointment_category ? TRANSPORT_TYPE_PRIVATE : f.transport_type,
                          other_subtype: value === CATEGORY_OTHER ? f.other_subtype : "",
                          other_subtype_text: value === CATEGORY_OTHER ? f.other_subtype_text : "",
                        }))}>
                        {label}
                      </Button>
                    );
                  })}
                </div>
                {editing && (
                  <p className="text-[11px] text-muted-foreground mt-1">The category of an existing appointment cannot be changed.</p>
                )}
              </div>
            )}

            {form.appointment_category === CATEGORY_OTHER && (
              <div className="space-y-2">
                <Label>Kind of appointment *</Label>
                <div className="grid grid-cols-2 gap-2">
                  {OTHER_SUBTYPES.map(o => (
                    <Button key={o.value} type="button" size="sm"
                      variant={form.other_subtype === o.value ? "default" : "outline"}
                      aria-pressed={form.other_subtype === o.value}
                      onClick={() => setForm(f => ({ ...f, other_subtype: o.value, other_subtype_text: o.value === "other" ? f.other_subtype_text : "" }))}>
                      {o.label}
                    </Button>
                  ))}
                </div>
                {form.other_subtype === "other" && (
                  <Input value={form.other_subtype_text} placeholder="What is the appointment for?"
                    onChange={e => setForm({ ...form, other_subtype_text: e.target.value })} />
                )}
              </div>
            )}

            {/* Both appointment categories can use Modivcare, our drivers, or family. */}
            {(drivers.length === 0 || form.appointment_category) && (
            <div>
              <Label>Who is driving?</Label>
              <div className={`mt-1 grid gap-2 ${drivers.length ? "grid-cols-3" : "grid-cols-2"}`}>
                {[
                  [TRANSPORT_TYPE_MOTIVECARE, "Modivcare"],
                  [TRANSPORT_TYPE_PRIVATE, drivers.length ? "One of our drivers" : "Private company"],
                  ...(drivers.length ? [[TRANSPORT_TYPE_FAMILY, "Family / responsible party"]] : []),
                ].map(([value, label]) => {
                  const selected = transportType(form) === value;
                  return (
                    <Button key={value} type="button" size="sm"
                      variant={selected ? "default" : "outline"}
                      aria-pressed={selected}
                      disabled={!!editing && !selected}
                      onClick={() => !editing && setForm(f => ({ ...f, transport_type: value }))}>
                      {label}
                    </Button>
                  );
                })}
              </div>
              {editing && (
                <p className="text-[11px] text-muted-foreground mt-1">The type of an existing appointment cannot be changed.</p>
              )}
            </div>
            )}

            {isPrivateForm && form.appointment_category && (
              <>
                <TransportRideDriverFields form={form} setForm={setForm} drivers={
                  // Keep a now-inactive driver selectable on an existing ride.
                  formDriver && formDriver.active === false ? [...activeDrivers, formDriver] : activeDrivers
                } driver={formDriver} editing={editing} />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Appointment Date *</Label>
                    {/* No min and no 6-day rule for private rides. */}
                    <Input type="date" className="mt-1" value={form.appointment_date}
                      onChange={e => setForm({ ...form, appointment_date: e.target.value })} />
                  </div>
                  <div>
                    <Label>Appointment Time</Label>
                    <Input type="time" className="mt-1" value={form.appointment_time}
                      onChange={e => setForm({ ...form, appointment_time: e.target.value })} />
                  </div>
                </div>
                <RideDestinationFields form={form} setForm={setForm} provider={provider} />
                {form.appointment_category === CATEGORY_MEDICAL && (
                  <div>
                    <Label>PCP appointment note (optional)</Label>
                    <Input className="mt-1" value={form.pcp_appointment_note} onChange={e => setForm({ ...form, pcp_appointment_note: e.target.value })}
                      placeholder="Which PCP appointment this is for" />
                  </div>
                )}
                <div>
                  <Label>Status</Label>
                  <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Notes</Label>
                  <Textarea className="mt-1 min-h-[60px]" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Add notes here..." />
                </div>
              </>
            )}

            {isFamilyForm && form.appointment_category && (
              <>
                <p className="rounded border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900">
                  Family or a responsible party is taking the resident. This is a reminder only, so the resident is ready
                  for pickup: no driver, no driver pay and no resident charge. The overseer still gets the day-before and
                  day-after tasks.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Appointment Date *</Label>
                    <Input type="date" className="mt-1" value={form.appointment_date}
                      onChange={e => setForm({ ...form, appointment_date: e.target.value })} />
                  </div>
                  <div>
                    <Label>Appointment Time</Label>
                    <Input type="time" className="mt-1" value={form.appointment_time}
                      onChange={e => setForm({ ...form, appointment_time: e.target.value })} />
                  </div>
                </div>
                <RideDestinationFields form={form} setForm={setForm} provider={provider} />
                {form.appointment_category === CATEGORY_MEDICAL && (
                  <div>
                    <Label>PCP appointment note (optional)</Label>
                    <Input className="mt-1" value={form.pcp_appointment_note} onChange={e => setForm({ ...form, pcp_appointment_note: e.target.value })}
                      placeholder="Which PCP appointment this is for" />
                  </div>
                )}
                <div>
                  <Label>Status</Label>
                  <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Notes</Label>
                  <Textarea className="mt-1 min-h-[60px]" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
                    placeholder="Who is picking them up, phone number, pickup time..." />
                </div>
              </>
            )}

            {/* Legacy private appointment read before the rides migration is live. */}
            {isPrivateForm && !form.appointment_category && drivers.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Rides with our drivers need a database update that is not live yet. Modivcare appointments still save.
              </p>
            )}

            {!isPrivateForm && !isFamilyForm && (drivers.length === 0 || form.appointment_category) && (<>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Appointment Date *</Label>
                <Input type="date" className="mt-1" value={form.appointment_date}
                  onChange={e => setForm({ ...form, appointment_date: e.target.value })} />
              </div>
              <div>
                <Label>Appointment Time</Label>
                <Input type="time" className="mt-1" value={form.appointment_time}
                  onChange={e => setForm({ ...form, appointment_time: e.target.value })} />
              </div>
            </div>
            {showNoticeWarning && (
              <p role="status" className="text-xs font-medium text-amber-700 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {MODIVCARE_NOTICE_WARNING}
              </p>
            )}

            {drivers.length > 0 && <RideDestinationFields form={form} setForm={setForm} provider={provider} />}
            <div className="grid grid-cols-2 gap-3">
              {drivers.length === 0 && (
              <div>
                <Label>Destination</Label>
                <Input className="mt-1" value={form.destination} onChange={e => setForm({ ...form, destination: e.target.value })} placeholder="Clinic / facility" />
              </div>
              )}
              <div>
                <Label>Purpose</Label>
                <Input className="mt-1" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })} placeholder="e.g. PCP follow-up" />
              </div>
            </div>

            {form.appointment_category !== CATEGORY_OTHER && (
              <div>
                <Label>PCP appointment note (optional)</Label>
                <Input className="mt-1" value={form.pcp_appointment_note} onChange={e => setForm({ ...form, pcp_appointment_note: e.target.value })}
                  placeholder="Which PCP appointment this is for" />
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Ambulatory Status *</Label>
                <Select
                  value={form.ambulatory_status}
                  onValueChange={v => setForm(f => ({
                    ...f,
                    ambulatory_status: v,
                    // Keep transport_mode consistent with the status:
                    //  • ambulatory → force "ambulatory" (and lock the mode select)
                    //  • non_ambulatory → clear an "ambulatory" (or empty) mode so
                    //    the user must actively pick a real one.
                    transport_mode: v === "ambulatory"
                      ? "ambulatory"
                      : (f.transport_mode === "ambulatory" ? "" : f.transport_mode),
                  }))}
                >
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {AMBULATORY_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Transport Mode *</Label>
                <Select
                  value={form.transport_mode}
                  onValueChange={v => setForm({ ...form, transport_mode: v })}
                  disabled={form.ambulatory_status === "ambulatory"}
                >
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select mode..." /></SelectTrigger>
                  <SelectContent>
                    {(form.ambulatory_status === "non_ambulatory"
                      ? TRANSPORT_MODES.filter(o => o.value !== "ambulatory")
                      : TRANSPORT_MODES
                    ).map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                {form.ambulatory_status === "non_ambulatory" && !form.transport_mode && (
                  <p className="text-[11px] text-destructive mt-1">Required — pick a specific transport mode.</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 items-center">
              <div>
                <Label>Status</Label>
                <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2 pt-5">
                <Switch id="elig" checked={form.eligibility_checked} onCheckedChange={v => setForm({ ...form, eligibility_checked: v })} />
                <Label htmlFor="elig">Eligibility checked</Label>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Switch id="overseer" checked={form.overseer_notified} onCheckedChange={v => setForm({ ...form, overseer_notified: v })} />
              <Label htmlFor="overseer">Overseer notified</Label>
            </div>

            {/* ── PCS sub-process (only when non-ambulatory) ───────────────── */}
            {form.ambulatory_status === "non_ambulatory" && (() => {
              // Shared validity logic (see pcsOnFileState). A still-valid form
              // on file satisfies the requirement without re-running the
              // new-form workflow.
              const { onFileValid, onFileExpired } = pcsOnFileState(form);
              return (
              <div className="rounded-lg border border-purple-200 bg-purple-50/40 p-3 space-y-3">
                <p className="text-sm font-semibold text-purple-900">PCS Sub-Process (required — non-ambulatory)</p>

                {/* PCS already on file */}
                <div className="space-y-2 border-b border-purple-200 pb-3">
                  <div className="flex items-center gap-2">
                    <Switch id="pcs_on_file" checked={form.pcs_on_file}
                      onCheckedChange={v => setForm({ ...form, pcs_on_file: v })} />
                    <Label htmlFor="pcs_on_file">Resident already has a valid PCS on file</Label>
                  </div>
                  {form.pcs_on_file && (
                    <div>
                      <Label>PCS on file — expiration date</Label>
                      <Input type="date" className="mt-1" value={form.pcs_on_file_expiration}
                        onChange={e => setForm({ ...form, pcs_on_file_expiration: e.target.value })} />
                      <p className="text-[11px] text-muted-foreground mt-1">Valid up to one year from the provider's signature.</p>
                    </div>
                  )}
                  {onFileValid && (
                    <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      Valid PCS on file{form.pcs_on_file_expiration ? ` until ${format(new Date(form.pcs_on_file_expiration + "T12:00:00"), "MMM d, yyyy")}` : ""} — PCS requirement satisfied.
                    </p>
                  )}
                  {onFileExpired && (
                    <p className="text-xs font-medium text-destructive flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      PCS on file expired {format(new Date(form.pcs_on_file_expiration + "T12:00:00"), "MMM d, yyyy")} — a new PCS is required.
                    </p>
                  )}
                </div>

                <div>
                  <Label>PCS Plan</Label>
                  <Select value={form.pcs_plan} onValueChange={v => setForm({ ...form, pcs_plan: v })}>
                    <SelectTrigger className="mt-1"><SelectValue placeholder="Select plan..." /></SelectTrigger>
                    <SelectContent>
                      {PLAN_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {!derivedPlan && (
                    <p className="text-[11px] text-amber-700 mt-1">No Medi-Cal plan detected on Insurance tab — select manually.</p>
                  )}
                </div>

                {/* New-form workflow — hidden when a valid PCS is already on file */}
                {!onFileValid && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ["pcs_form_filled", "PCS form filled"],
                        ["pcs_sent_to_pcp", "Sent to PCP"],
                        ["pcs_audited", "Audited"],
                        ["pcs_submitted", "Submitted"],
                        ["pcs_called_24h", "24h confirmation call"],
                        ["pcs_processed", "Processed"],
                      ].map(([k, label]) => (
                        <div key={k} className="flex items-center gap-2">
                          <Switch id={k} checked={form[k]} onCheckedChange={v => setForm({ ...form, [k]: v })} />
                          <Label htmlFor={k} className="text-xs">{label}</Label>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label>Submission Method</Label>
                        <Select value={form.pcs_submission_method} onValueChange={v => setForm({ ...form, pcs_submission_method: v })}>
                          <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
                          <SelectContent>
                            {SUBMISSION_METHODS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label>Follow-up Date</Label>
                        <Input type="date" className="mt-1" value={form.pcs_followup_date}
                          onChange={e => setForm({ ...form, pcs_followup_date: e.target.value })} />
                      </div>
                    </div>

                    {/* PCS form attachment */}
                    <div>
                      <Label className="text-xs">PCS Form (signed / returned)</Label>
                      <div className="flex items-center gap-2 mt-1">
                        <Label className="cursor-pointer">
                          <Button type="button" size="sm" variant="outline" asChild disabled={uploading}>
                            <span><Upload className="w-3 h-3 mr-1" />{uploading ? "Uploading..." : "Upload"}</span>
                          </Button>
                          <Input type="file" className="hidden" onChange={handlePcsUpload} disabled={uploading} />
                        </Label>
                        {form.pcs_form_file_url && (
                          <StorageLink value={form.pcs_form_file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">
                            View uploaded
                          </StorageLink>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-1">Max 25 MB. Mirrored to Documents tab.</p>
                    </div>

                    {/* Read-only submission route */}
                    {form.pcs_plan && <SubmissionRouteCard plan={form.pcs_plan} onCopy={copyToClipboard} />}
                  </>
                )}
              </div>
              );
            })()}

            <div>
              <Label>Notes</Label>
              <Textarea className="mt-1 min-h-[80px]" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Add notes here..." />
            </div>
            </>)}
          </div>
            );
          })()}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate(form)}
              disabled={!form.appointment_date
                || (drivers.length > 0 && !form.appointment_category)
                || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Read-only PCS submission-route reference card ──────────────────────────
function SubmissionRouteCard({ plan, onCopy }) {
  const route = PCS_ROUTES[plan];
  if (!route) return null;

  if (plan === "anthem") {
    const { priority, no_rush } = route;
    return (
      <div className="rounded border bg-white p-2.5 space-y-2 text-xs">
        <p className="font-semibold text-foreground">Anthem — Submission Route</p>
        <div className="rounded bg-emerald-50 border border-emerald-200 p-2 space-y-1">
          <p className="font-medium text-emerald-800">Priority (email) — {priority.note}</p>
          <RouteRow label="To" value={priority.to} onCopy={onCopy} />
          <RouteRow label="Subject" value={priority.subject} onCopy={onCopy} />
          <RouteRow label="CC" value={priority.cc} onCopy={onCopy} />
          <p className="text-muted-foreground">Attn: {priority.attn}</p>
        </div>
        <div className="rounded bg-slate-50 border border-slate-200 p-2 space-y-1">
          <p className="font-medium text-slate-700">No-rush (fax) — {no_rush.sla}</p>
          <RouteRow label="Fax" value={no_rush.fax} onCopy={onCopy} />
          <p className="text-muted-foreground">Attn: {no_rush.attn}</p>
        </div>
      </div>
    );
  }

  // health_net
  const d = route.default;
  return (
    <div className="rounded border bg-white p-2.5 space-y-2 text-xs">
      <p className="font-semibold text-foreground">Health Net — Submission Route</p>
      <div className="rounded bg-slate-50 border border-slate-200 p-2 space-y-1">
        <p className="font-medium text-slate-700">{d.unit} (fax)</p>
        <RouteRow label="Fax" value={d.fax} onCopy={onCopy} />
      </div>
    </div>
  );
}

function RouteRow({ label, value, onCopy }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span><span className="text-muted-foreground">{label}: </span><span className="font-mono">{value}</span></span>
      <Button type="button" size="icon" variant="ghost" className="h-5 w-5 shrink-0" onClick={() => onCopy(value, label)}>
        <Copy className="w-3 h-3" />
      </Button>
    </div>
  );
}
