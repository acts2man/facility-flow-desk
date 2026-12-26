import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Pencil, Trash2, CheckCircle2, RefreshCw, Workflow, PlayCircle, ShieldOff, ShieldCheck, Info } from "lucide-react";
import CoverageLapseDialog from "@/components/insurance/CoverageLapseDialog";
import { lapseClockText } from "@/lib/coverageLapse";
import { setLapseNoticeDate } from "@/lib/coverageLapseApi";
import { aliasForProfile, isMasterCare } from "@/lib/payerCanonical";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { format } from "date-fns";
import SSNField from "@/components/security/SSNField";
import InsuranceWorkflowPanel from "@/components/insurance/InsuranceWorkflowPanel";
import { statusLabel, relativeDays, TERMINAL_STATUSES } from "@/components/insurance/insuranceWorkflowConstants";
import { canAccessSSN, hasPermission, canVerifyInsuranceAddress, insuranceAddressSavedByLabel } from "@/lib/permissions";

// Medi-Medi: Medicare + Medi-Cal that comes through SSI. The label deliberately
// does NOT contain "Medi-Cal": the renewal-due alert job and the Medi-Cal mailing
// address section both key on that text, and this coverage has no county renewal.
export const MEDI_MEDI = "Medi-Medi (Medicare + SSI)";
export const MEDI_MEDI_HINT =
  "For a resident who has Medicare and also Medi-Cal that came automatically through SSI. " +
  "The Medi-Cal is part of the Medicare/SSI record, not a separate policy: no county Medi-Cal renewal " +
  "packet and no separate renewal date to track. If SSI stops, the county reviews the Medi-Cal. " +
  "A resident with Medicare and a regular county Medi-Cal case should instead get Medicare and a Medi-Cal policy.";

const POLICY_OPTIONS = [
  "Anthem Blue Cross (Medi-Cal)",
  "Health Net (Medi-Cal)",
  "Molina",
  "United Healthcare",
  "Medicare",
  MEDI_MEDI,
  "Kaiser",
  "Other",
];

const EMPTY_FORM = {
  policy_name: "",
  policy_name_custom: "",
  policy_number: "",
  case_number: "",
  insurance_start_date: "",
  insurance_expiration_date: "",
  is_primary: false,
  status: "active",
  notes: "",
};

export default function InsuranceTab({ residentId, resident }) {
  const { user, functionalRole, additionalRoles } = useAuth();
  // CRUD on policies/workflows is gated by the manage_insurance permission
  // (covers accounting_manager, resident_services_coordinator, executive_director,
  // app_manager, and platform admin). SSN reveal/edit is a separate gate below.
  const canManageInsurance = hasPermission(functionalRole, user?.role, "manage_insurance");
  const canViewSSN = canAccessSSN(functionalRole, user?.role);
  // "Verify Mailing Address" is a narrower gate than manage_insurance: it also
  // includes home_admin (who lacks manage_insurance), so it must be checked
  // independently of canManageInsurance for the button to appear for that role.
  const canVerifyAddress = canVerifyInsuranceAddress(functionalRole, user?.role, additionalRoles);
  const qc = useQueryClient();
  const { toast } = useToast();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [renewDialog, setRenewDialog] = useState(null);
  const [newExpiryDate, setNewExpiryDate] = useState("");
  // Medi-Cal mailing-address section (opened per policy; null = closed).
  const [addressDialog, setAddressDialog] = useState(null);   // the policy being edited
  const [mailingSource, setMailingSource] = useState("home"); // "home" | "other"
  const [mailingOther, setMailingOther] = useState("");       // editable address when source === "other"
  const [activeWorkflow, setActiveWorkflow] = useState(null);  // { workflow, policy }

  const { data: policies = [], isLoading } = useQuery({
    queryKey: ["insurance-policies", residentId],
    queryFn: () => base44.entities.InsurancePolicy.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: workflows = [] } = useQuery({
    queryKey: ["insurance-workflows", residentId],
    queryFn: () => base44.entities.InsuranceWorkflow.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Resident's current home address = assigned_facility_id -> facility.address
  // (single full-address text field). Same join for all residents, bed-lease
  // included. Used to prefill the Medi-Cal mailing-address section.
  const { data: facility = null } = useQuery({
    queryKey: ["facility", resident?.assigned_facility_id],
    queryFn: () => base44.entities.Facility.filter({ id: resident?.assigned_facility_id }).then(f => f[0] || null),
    enabled: !!resident?.assigned_facility_id,
  });
  const homeAddress = facility?.address || "";

  // Coverage-lapse events (MasterCare coverage drop → re-establish). Open one =
  // status === "open"; drives the lapse banner + action button.
  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const { data: lapseEvents = [] } = useQuery({
    queryKey: ["coverage-lapse", residentId],
    queryFn: () => base44.entities.CoverageLapseEvent.filter({ resident_id: residentId }, "-lapse_start_date"),
    enabled: !!residentId,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const openLapse = lapseEvents.find(e => e.status === "open") || null;

  // Coverage-lapse is a MasterCare mechanism: only offer "Mark Coverage Lapsed"
  // when the resident has a MasterCare billing profile (alias canonical/name
  // contains "mastercare"), active or not.
  const isMCResident = useMemo(() => billingProfiles.some(p => {
    const alias = aliasForProfile(p, payerAliases);
    if (isMasterCare(alias)) return true;
    const hay = `${alias?.alias || p.payer_name || ""} ${p.payer_type || ""}`.toLowerCase();
    return hay.includes("mastercare");
  }), [billingProfiles, payerAliases]);
  const [coverageDialogOpen, setCoverageDialogOpen] = useState(false);
  const [coverageMode, setCoverageMode] = useState("lapse"); // "lapse" | "reestablish"
  const [noticeInput, setNoticeInput] = useState("");
  const [savingNotice, setSavingNotice] = useState(false);
  // Adding the notice date starts the 30-day clock; the database trigger
  // then plans the day-30 accounting task and clears the "no notice" alert.
  const saveNoticeDate = async () => {
    if (!openLapse?.id || !noticeInput) return;
    setSavingNotice(true);
    try {
      await setLapseNoticeDate(openLapse, noticeInput);
      qc.invalidateQueries({ queryKey: ["coverage-lapse", residentId] });
      setNoticeInput("");
      toast({ title: "Notice date saved", description: "The 30-day clock now runs from this date." });
    } catch (err) {
      toast({ title: "Could not save the notice date", description: err.message, variant: "destructive" });
    } finally {
      setSavingNotice(false);
    }
  };

  // Map: policy_id → active (non-terminal) workflow for that policy
  const workflowByPolicy = {};
  let residentLevelSetup = null;
  for (const w of workflows) {
    if (w.completed_at) continue;
    if (TERMINAL_STATUSES.has(w.current_status)) continue;
    if (w.policy_id) workflowByPolicy[w.policy_id] = w;
    else if (w.workflow_type === "setup") residentLevelSetup = w;
  }

  const saveMutation = useMutation({
    mutationFn: async (formData) => {
      const payload = {
        resident_id: residentId,
        policy_name: formData.policy_name,
        policy_name_custom: formData.policy_name === "Other" ? (formData.policy_name_custom || undefined) : undefined,
        policy_number: formData.policy_number || undefined,
        case_number: formData.case_number || undefined,
        insurance_start_date: formData.insurance_start_date || undefined,
        insurance_expiration_date: formData.insurance_expiration_date || undefined,
        is_primary: formData.is_primary,
        status: editing?.status === "renewed" ? "renewed" : "active",
        notes: formData.notes || undefined,
      };

      if (editing) {
        return base44.entities.InsurancePolicy.update(editing.id, payload);
      } else {
        return base44.entities.InsurancePolicy.create(payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
      setDialogOpen(false);
      setEditing(null);
      setForm(EMPTY_FORM);
      toast({ title: editing ? "Policy updated" : "Policy added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const renewMutation = useMutation({
    mutationFn: async ({ id, expiryDate, recordWorkflow }) => {
      await base44.entities.InsurancePolicy.update(id, {
        status: "renewed",
        insurance_expiration_date: expiryDate,
      });
      // For audit, create a minimal completed workflow record (Skip Workflow path)
      if (recordWorkflow) {
        const now = new Date().toISOString();
        await base44.entities.InsuranceWorkflow.create({
          policy_id: id,
          resident_id: residentId,
          workflow_type: "renewal",
          current_status: "renewed",
          assigned_to: user.id,
          started_at: now,
          last_activity_at: now,
          completed_at: now,
          outcome: "completed",
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
      qc.invalidateQueries({ queryKey: ["insurance-workflows", residentId] });
      setRenewDialog(null);
      setNewExpiryDate("");
      toast({ title: "Policy marked as renewed" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Medi-Cal mailing address (Medi-Cal only). Opening the section does NOT touch
  // the server; only SAVING calls the RPC, which stamps the address + resolves
  // the alert. The UI does NOT optimistically mark verified — it waits for
  // { ok: true }, then refetches the policy and closes the section. On
  // { ok: false } (e.g. empty address) it keeps the section open and toasts.
  const saveAddressMutation = useMutation({
    mutationFn: async ({ policy, address, source }) => {
      const { data, error } = await supabase.rpc("save_insurance_mailing_address", {
        p_policy_id: policy.id,
        p_mailing_address: address,
        p_source: source,
        p_saved_by: insuranceAddressSavedByLabel(functionalRole, user?.role, user?.full_name || user?.email),
      });
      if (error) throw new Error(error.message);
      if (!data?.ok) throw new Error(data?.error || "Could not save mailing address.");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
      setAddressDialog(null);
      toast({ title: "Mailing address saved" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Open the mailing-address section for a policy. Seeds the toggle + editable
  // field from the policy's saved values, falling back to the home address.
  const handleOpenAddress = (policy) => {
    const savedOther = policy.mailing_address_source === "other";
    setMailingSource(savedOther ? "other" : "home");
    setMailingOther(savedOther && policy.mailing_address ? policy.mailing_address : homeAddress);
    setAddressDialog(policy);
  };

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.InsurancePolicy.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
      toast({ title: "Policy removed" });
    },
  });

  const startWorkflowMutation = useMutation({
    mutationFn: async ({ workflow_type, policy_id, initialStatus }) => {
      const now = new Date().toISOString();
      const created = await base44.entities.InsuranceWorkflow.create({
        policy_id: policy_id || undefined,
        resident_id: residentId,
        workflow_type,
        current_status: initialStatus,
        assigned_to: user.id,
        started_at: now,
        last_activity_at: now,
      });
      return created;
    },
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["insurance-workflows", residentId] });
      const policy = policies.find(p => p.id === created.policy_id) || null;
      setActiveWorkflow({ workflow: created, policy });
      toast({ title: "Workflow started" });
    },
    onError: (err) => toast({ title: "Error starting workflow", description: err.message, variant: "destructive" }),
  });

  const handleEdit = (policy) => {
    setEditing(policy);
    setForm({
      policy_name: policy.policy_name || "",
      policy_name_custom: policy.policy_name_custom || "",
      policy_number: policy.policy_number || resident?.medi_cal_cin || "",
      case_number: policy.case_number || "",
      insurance_start_date: policy.insurance_start_date || "",
      insurance_expiration_date: policy.insurance_expiration_date || "",
      is_primary: policy.is_primary || false,
      notes: policy.notes || "",
    });
    setDialogOpen(true);
  };

  const handleNew = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, policy_number: resident?.medi_cal_cin || "" });
    setDialogOpen(true);
  };

  const handleBeginSetup = () => {
    startWorkflowMutation.mutate({
      workflow_type: "setup",
      policy_id: null,
      initialStatus: "setup_not_started",
    });
  };

  const handleOpenWorkflow = (policy) => {
    const existing = workflowByPolicy[policy.id];
    if (existing) {
      setActiveWorkflow({ workflow: existing, policy });
    } else {
      // Open empty panel inviting renewal start (set local state, then start on click)
      setActiveWorkflow({ workflow: null, policy, pendingStart: true });
    }
  };

  const handleStartRenewal = (policy) => {
    startWorkflowMutation.mutate({
      workflow_type: "renewal",
      policy_id: policy.id,
      initialStatus: "renewal_not_started",
    });
  };

  if (isLoading) {
    return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  // ── Render workflow panel as full-tab replacement when active ─────────────
  if (activeWorkflow?.workflow) {
    return (
      <InsuranceWorkflowPanel
        workflow={activeWorkflow.workflow}
        policy={activeWorkflow.policy}
        resident={resident}
        onClose={() => setActiveWorkflow(null)}
        onCompleted={() => {
          qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
          qc.invalidateQueries({ queryKey: ["insurance-workflows", residentId] });
        }}
      />
    );
  }

  if (activeWorkflow?.pendingStart) {
    return (
      <div className="border rounded-lg p-6 space-y-4 text-center">
        <h3 className="font-semibold">No active renewal workflow for this policy</h3>
        <p className="text-sm text-muted-foreground">Start a renewal workflow to track calls, document submissions, and approval steps over time.</p>
        <div className="flex justify-center gap-2">
          <Button variant="outline" onClick={() => setActiveWorkflow(null)}>Back</Button>
          <Button onClick={() => {
            handleStartRenewal(activeWorkflow.policy);
            setActiveWorkflow(null);
          }}>
            <PlayCircle className="w-4 h-4 mr-1" />Start Renewal Workflow
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <h3 className="text-base font-semibold text-foreground">Insurance Policies</h3>
        {canManageInsurance && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={handleNew}>
              <Plus className="w-4 h-4 mr-1.5" />Add Policy
            </Button>
            <Button size="sm" onClick={handleBeginSetup} disabled={!!residentLevelSetup}>
              <Workflow className="w-4 h-4 mr-1.5" />
              {residentLevelSetup ? "Setup In Progress" : "Begin Insurance Setup"}
            </Button>
            {openLapse ? (
              <Button size="sm" variant="outline" className="border-emerald-400 text-emerald-700 hover:bg-emerald-50"
                onClick={() => { setCoverageMode("reestablish"); setCoverageDialogOpen(true); }}>
                <ShieldCheck className="w-4 h-4 mr-1.5" />Mark Re-established
              </Button>
            ) : isMCResident ? (
              <Button size="sm" variant="outline" className="border-amber-400 text-amber-700 hover:bg-amber-50"
                onClick={() => { setCoverageMode("lapse"); setCoverageDialogOpen(true); }}>
                <ShieldOff className="w-4 h-4 mr-1.5" />Mark Coverage Lapsed
              </Button>
            ) : null}
          </div>
        )}
      </div>

      {/* Active coverage-lapse banner */}
      {openLapse && (
        <Card className="border-amber-300 bg-amber-50/50">
          <CardContent className="pt-4 flex items-center justify-between">
            <div>
              <p className="font-medium text-sm text-amber-900">Coverage lapsed since {openLapse.lapse_start_date ? format(new Date(openLapse.lapse_start_date + "T12:00:00"), "MMM d, yyyy") : "—"}.</p>
              <p className="text-xs text-amber-900">{lapseClockText(openLapse)}</p>
              {openLapse.reason && <p className="text-xs text-muted-foreground">Reason: {openLapse.reason.replace(/_/g, " ")}</p>}
              {canManageInsurance && !openLapse.notice_received_date && !openLapse.paused_billing && (
                <div className="mt-2 flex items-center gap-2">
                  <Label className="text-xs">Notice received</Label>
                  <Input type="date" value={noticeInput} onChange={e => setNoticeInput(e.target.value)} className="h-8 w-40" />
                  <Button size="sm" variant="outline" disabled={!noticeInput || savingNotice} onClick={saveNoticeDate}>
                    {savingNotice ? "Saving..." : "Save notice date"}
                  </Button>
                </div>
              )}
            </div>
            {canManageInsurance && (
              <Button size="sm" variant="outline" className="border-emerald-400 text-emerald-700 hover:bg-emerald-50"
                onClick={() => { setCoverageMode("reestablish"); setCoverageDialogOpen(true); }}>
                Mark Re-established
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Resident-level setup banner */}
      {residentLevelSetup && (
        <Card className="border-amber-300 bg-amber-50/50">
          <CardContent className="pt-4 flex items-center justify-between">
            <div>
              <p className="font-medium text-sm">Insurance Setup in Progress</p>
              <p className="text-xs text-muted-foreground">
                Status: {statusLabel(residentLevelSetup.current_status, residentLevelSetup.custom_status_note)}
                {" · "}Last activity {relativeDays(residentLevelSetup.last_activity_at)}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setActiveWorkflow({ workflow: residentLevelSetup, policy: null })}>
              Open
            </Button>
          </CardContent>
        </Card>
      )}

      {policies.length === 0 && !residentLevelSetup && (
        <div className="text-center py-10 text-muted-foreground text-sm border rounded-lg">
          No insurance policies on file.
        </div>
      )}

      <div className="grid gap-4">
        {policies.map((policy) => {
          const wf = workflowByPolicy[policy.id];
          // Verify Mailing Address + the verification status line are Medi-Cal-only.
          const isMediCal = (policy.policy_name || "").includes("Medi-Cal");
          // Medicare-only reminder box (Social Security / payee mailing address).
          const isMedicare =
            policy.policy_name === "Medicare" ||
            policy.policy_name === MEDI_MEDI ||
            (policy.policy_name === "Other" &&
              (policy.policy_name_custom || "").toLowerCase().includes("medicare"));
          return (
            <Card key={policy.id} className="border">
              <CardHeader className="pb-2 flex flex-row items-start justify-between max-md:flex-col max-md:gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <CardTitle className="text-base">
                    {policy.policy_name === "Other" && policy.policy_name_custom ? policy.policy_name_custom : policy.policy_name}
                  </CardTitle>
                  {policy.is_primary && <Badge className="bg-primary/10 text-primary text-xs">Primary</Badge>}
                  {policy.status === "renewed" && (
                    <Badge className="bg-emerald-100 text-emerald-700 text-xs flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />Renewed
                    </Badge>
                  )}
                  {wf && (
                    <Badge className="bg-blue-100 text-blue-700 text-xs">
                      {statusLabel(wf.current_status, wf.custom_status_note)} — {relativeDays(wf.last_activity_at)}
                    </Badge>
                  )}
                  {policy.status !== "renewed" && policy.insurance_expiration_date && (() => {
                    // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
                    const today = new Date().toISOString().split("T")[0];
                    const exp = policy.insurance_expiration_date;
                    const daysUntil = Math.ceil((new Date(exp + "T12:00:00") - new Date()) / 86400000);
                    if (exp < today) {
                      return <Badge variant="destructive" className="text-xs">Expired</Badge>;
                    } else if (daysUntil <= 30) {
                      return (
                        <Badge className={`text-xs ${daysUntil <= 7 ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>
                          Expires in {daysUntil}d
                        </Badge>
                      );
                    }
                    return null;
                  })()}
                </div>
                {(canManageInsurance || (isMediCal && canVerifyAddress)) && (
                  <div className="flex gap-1 items-center flex-wrap">
                    {canManageInsurance && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => handleOpenWorkflow(policy)}
                          title={wf ? "Open workflow" : "Start workflow"}
                        >
                          <Workflow className="w-3 h-3 mr-1" />Workflow
                        </Button>
                        {policy.status !== "renewed" && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs text-emerald-700 border-emerald-300 hover:bg-emerald-50"
                            onClick={() => { setRenewDialog(policy); setNewExpiryDate(""); }}
                          >
                            <RefreshCw className="w-3 h-3 mr-1" />Renew
                          </Button>
                        )}
                      </>
                    )}
                    {isMediCal && canVerifyAddress && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs text-blue-700 border-blue-300 hover:bg-blue-50"
                        onClick={() => handleOpenAddress(policy)}
                      >
                        <ShieldCheck className="w-3 h-3 mr-1" />Verify Mailing Address
                      </Button>
                    )}
                    {canManageInsurance && (
                      <>
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => handleEdit(policy)}>
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => deleteMutation.mutate(policy.id)}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {policy.policy_number && (
                    <div>
                      <p className="text-xs text-muted-foreground">Policy / CIN #</p>
                      <p className="font-medium">{policy.policy_number}</p>
                    </div>
                  )}
                  {policy.case_number && (
                    <div>
                      <p className="text-xs text-muted-foreground">Case #</p>
                      <p className="font-medium">{policy.case_number}</p>
                    </div>
                  )}
                  {policy.insurance_start_date && (
                    <div>
                      <p className="text-xs text-muted-foreground">Start Date</p>
                      <p className="font-medium">{format(new Date(policy.insurance_start_date + "T12:00:00"), "MMM d, yyyy")}</p>
                    </div>
                  )}
                  {policy.insurance_expiration_date && (
                    <div>
                      <p className="text-xs text-muted-foreground">Expiration Date</p>
                      <p className="font-medium">{format(new Date(policy.insurance_expiration_date + "T12:00:00"), "MMM d, yyyy")}</p>
                    </div>
                  )}
                </div>

                {/* Medicare-only standing reminder about the Social Security /
                    payee mailing address and Medi-Medi reinstatement path.
                    Static informational text — not driven by any DB field. */}
                {isMedicare && (
                  <div className="rounded-md border border-purple-300 bg-purple-50 p-3 dark:border-purple-800 dark:bg-purple-950/40">
                    <div className="flex items-start gap-2">
                      <Info className="w-4 h-4 mt-0.5 shrink-0 text-purple-700 dark:text-purple-300" />
                      <div className="space-y-1.5 text-xs text-purple-900 dark:text-purple-100">
                        <p className="font-semibold text-sm">Medicare / Social Security — address reminder</p>
                        <p>
                          If this resident has a payee service, the address Social Security and Medicare
                          have on file is the payee&apos;s CEPS P.O. Box — not the facility address:
                        </p>
                        <p className="font-semibold">PO Box 417010, Sacramento, CA 95841</p>
                        <p>
                          That P.O. Box is for Social Security and Medicare mail only. Do not use it for
                          county Medi-Cal renewal packets or the resident&apos;s personal mail.
                        </p>
                        <p>
                          Availity will show the resident&apos;s coverage, but it can&apos;t restore it.
                          To get a Medi-Medi resident back on Anthem you have to call the Medicare office
                          directly, and they verify against the payee&apos;s address on file — so give them
                          the CEPS P.O. Box above.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Mailing-address confirmation status — Medi-Cal only, read-only,
                    visible to anyone who can see the card (not role-gated). */}
                {isMediCal && (
                  <div className="text-xs">
                    {policy.address_verified_at ? (
                      <p className="text-emerald-700 flex items-start gap-1">
                        <ShieldCheck className="w-3 h-3 mt-0.5 shrink-0" />
                        <span>
                          Medi-Cal mail sent to: <span className="font-medium">{policy.mailing_address || "—"}</span>
                          {" — confirmed "}{format(new Date(policy.address_verified_at), "MMM d, yyyy")}
                          {policy.address_verified_by ? ` by ${policy.address_verified_by}` : ""}
                        </span>
                      </p>
                    ) : (
                      <p className="text-muted-foreground">Mailing address not yet confirmed</p>
                    )}
                  </div>
                )}

                {/* SSN row — RSC/Executive only, via shared SSNField */}
                {canViewSSN && (
                  <SSNField
                    encrypted={policy.ssn_encrypted}
                    last4={policy.ssn_last4}
                    residentId={residentId}
                    policyId={policy.id}
                    onSave={async ({ encrypted, last4 }) => {
                      await base44.entities.InsurancePolicy.update(policy.id, {
                        ssn_encrypted: encrypted, ssn_last4: last4,
                      });
                      qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
                    }}
                  />
                )}

                {policy.notes && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Notes</p>
                    <p className="text-sm whitespace-pre-wrap bg-muted/30 rounded p-2">{policy.notes}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Renew Dialog */}
      <Dialog open={!!renewDialog} onOpenChange={(v) => { if (!v) { setRenewDialog(null); setNewExpiryDate(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Mark as Renewed</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Enter the new expiration date for <span className="font-medium text-foreground">{renewDialog?.policy_name}</span>.
            </p>
            <div>
              <Label>New Expiration Date *</Label>
              <Input type="date" className="mt-1" value={newExpiryDate} onChange={e => setNewExpiryDate(e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground">
              Skip Workflow → just record the renewal. For multi-step renewals, use the <span className="font-medium">Workflow</span> button.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setRenewDialog(null); setNewExpiryDate(""); }}>Cancel</Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={() => renewMutation.mutate({ id: renewDialog.id, expiryDate: newExpiryDate, recordWorkflow: true })}
              disabled={!newExpiryDate || renewMutation.isPending}
            >
              {renewMutation.isPending ? "Saving..." : "Confirm Renewal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Medi-Cal Mailing Address Dialog — opening it does NOT touch the server;
          only Save calls the RPC and resolves the alert. */}
      <Dialog open={!!addressDialog} onOpenChange={(v) => { if (!v) setAddressDialog(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Medi-Cal Mailing Address</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Confirm where Medi-Cal mail should be sent for{" "}
              <span className="font-medium text-foreground">{addressDialog?.policy_name}</span>.
            </p>
            <RadioGroup value={mailingSource} onValueChange={setMailingSource} className="space-y-2">
              <div className="flex items-start gap-2">
                <RadioGroupItem value="home" id="addr-home" className="mt-1" />
                <Label htmlFor="addr-home" className="cursor-pointer font-normal">
                  <span className="font-semibold">Same as current home address</span>
                  <span className="block text-xs text-muted-foreground font-normal">
                    {homeAddress || "No home address on file for this resident's facility."}
                  </span>
                </Label>
              </div>
              <div className="flex items-start gap-2">
                <RadioGroupItem value="other" id="addr-other" className="mt-1" />
                <Label htmlFor="addr-other" className="cursor-pointer font-normal">
                  <span className="font-semibold">Other</span>
                  <span className="block text-xs text-muted-foreground font-normal">Enter a different mailing address.</span>
                </Label>
              </div>
            </RadioGroup>

            {mailingSource === "home" ? (
              <div>
                <Label className="text-xs text-muted-foreground">Mailing address</Label>
                <Input className="mt-1" value={homeAddress} readOnly disabled />
              </div>
            ) : (
              <div>
                <Label className="text-xs text-muted-foreground">Mailing address *</Label>
                <Textarea
                  className="mt-1 min-h-[70px]"
                  placeholder="Street, City, State ZIP"
                  value={mailingOther}
                  onChange={e => setMailingOther(e.target.value)}
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddressDialog(null)}>Cancel</Button>
            <Button
              className="bg-blue-600 hover:bg-blue-700 text-white"
              onClick={() => saveAddressMutation.mutate({
                policy: addressDialog,
                address: mailingSource === "home" ? homeAddress : mailingOther,
                source: mailingSource,
              })}
              disabled={
                saveAddressMutation.isPending ||
                (mailingSource === "home" ? !homeAddress.trim() : !mailingOther.trim())
              }
            >
              {saveAddressMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={(v) => { setDialogOpen(v); if (!v) { setEditing(null); setForm(EMPTY_FORM); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Insurance Policy" : "Add Insurance Policy"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Policy Name *</Label>
              <Select value={form.policy_name} onValueChange={v => setForm({ ...form, policy_name: v })}>
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Select insurance..." />
                </SelectTrigger>
                <SelectContent>
                  {POLICY_OPTIONS.map(opt => (
                    <SelectItem key={opt} value={opt} title={opt === MEDI_MEDI ? MEDI_MEDI_HINT : undefined}>{opt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {form.policy_name === MEDI_MEDI && (
                <p className="mt-2 rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">{MEDI_MEDI_HINT}</p>
              )}
              {form.policy_name === "Other" && (
                <Input
                  className="mt-2"
                  placeholder="Enter policy name..."
                  value={form.policy_name_custom}
                  onChange={e => setForm({ ...form, policy_name_custom: e.target.value })}
                />
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Policy / CIN #</Label>
                <Input className="mt-1" placeholder="Policy number" value={form.policy_number} onChange={e => setForm({ ...form, policy_number: e.target.value })} />
              </div>
              <div>
                <Label>Case # (optional)</Label>
                <Input className="mt-1" placeholder="Case number" value={form.case_number} onChange={e => setForm({ ...form, case_number: e.target.value })} />
              </div>
            </div>
            {/* SSN management has moved out of the create form — use the SSN row on the policy card after save (Edit button) */}
            {editing && canViewSSN && (
              <div>
                <Label className="text-xs text-muted-foreground">SSN</Label>
                <SSNField
                  encrypted={editing.ssn_encrypted}
                  last4={editing.ssn_last4}
                  residentId={residentId}
                  policyId={editing.id}
                  onSave={async ({ encrypted, last4 }) => {
                    await base44.entities.InsurancePolicy.update(editing.id, {
                      ssn_encrypted: encrypted, ssn_last4: last4,
                    });
                    setEditing({ ...editing, ssn_encrypted: encrypted, ssn_last4: last4 });
                    qc.invalidateQueries({ queryKey: ["insurance-policies", residentId] });
                  }}
                />
              </div>
            )}
            {!editing && canViewSSN && (
              <p className="text-xs text-muted-foreground">SSN can be added after the policy is saved, using the secure Edit button on the policy card.</p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Start Date</Label>
                <Input type="date" className="mt-1" value={form.insurance_start_date} onChange={e => setForm({ ...form, insurance_start_date: e.target.value })} />
              </div>
              <div>
                <Label>Expiration Date</Label>
                <Input type="date" className="mt-1" value={form.insurance_expiration_date} onChange={e => setForm({ ...form, insurance_expiration_date: e.target.value })} />
              </div>
            </div>
            {editing && canVerifyAddress && (editing.policy_name || "").includes("Medi-Cal") && (
              <div className="rounded border p-3 space-y-2">
                <Label className="text-xs text-muted-foreground">Mailing address (Medi-Cal mail)</Label>
                <p className="text-sm">
                  {editing.mailing_address || "Not entered yet"}
                  {editing.address_verified_at && (
                    <span className="text-xs text-emerald-700">
                      {" — confirmed "}{format(new Date(editing.address_verified_at), "MMM d, yyyy")}
                      {editing.address_verified_by ? ` by ${editing.address_verified_by}` : ""}
                    </span>
                  )}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={() => handleOpenAddress(editing)}>
                  <ShieldCheck className="w-3 h-3 mr-1" />{editing.address_verified_at ? "Change / re-verify mailing address" : "Verify mailing address"}
                </Button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Switch checked={form.is_primary} onCheckedChange={v => setForm({ ...form, is_primary: v })} id="is-primary" />
              <Label htmlFor="is-primary">Primary insurance</Label>
            </div>
            <div>
              <Label>Notes (calls to county, case workers, etc.)</Label>
              <Textarea className="mt-1 min-h-[90px]" placeholder="Add notes here..." value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate(form)} disabled={!form.policy_name.trim() || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CoverageLapseDialog
        open={coverageDialogOpen}
        onOpenChange={setCoverageDialogOpen}
        mode={coverageMode}
        resident={resident}
        billingProfiles={billingProfiles}
        activeLapseEvent={openLapse}
      />
    </div>
  );
}