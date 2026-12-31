import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import {
  LEAD_SOURCE_OPTIONS, SOURCE_OTHER, SOURCE_GROUP_NO_FEE, SOURCE_GROUP_OUTSIDE, SOURCE_GROUP_LABELS,
  isLegacySource, sourceFeePatch, sourceIsOutsideCompany,
  SENIOR_ADVISORS, ADVISOR_OTHER, isListedAdvisor, PAYER_UNKNOWN,
  transitionOptions,
  AGENT_PAYMENT_TYPES, AGENT_PAYOUT_HELPER,
  facilityLabel, buildLeadPayload, leadCardError, leadIntakeError, withPayerNotKnownIfSupported,
  withMcLtExistingIfSupported,
} from "@/lib/leadCardFields";
import { applyTentativeHoldRules, tentativeHoldError } from "@/lib/tentativeHold";
import TentativeHoldFields from "@/components/leads/TentativeHoldFields";
import DuplicatePersonStop, { DuplicateReactivateHost } from "@/components/duplicates/DuplicatePersonStop";
import { useDuplicatePersonCheck } from "@/hooks/useDuplicatePersonCheck";
import { isDuplicateError } from "@/lib/duplicateCheck";
import { isMCLongTermLead } from "@/lib/mcLongTermTrack";

// Radix Select cannot hold "" as an item value; this sentinel clears a field.
const NONE = "__none__";

// Lead-card groundwork fields (target home, transition, payers, source other,
// agent use). The agent payment fields are INTENTIONAL GROUNDWORK: recorded
// now, connected to agent payouts in a later build. Nothing calculates or
// pays from them yet.
const empty = {
  first_name: "", last_name: "", date_of_birth: "", gender: "",
  care_level: "", notes: "", status: "lead", source: "", assigned_agent: "",
  source_other: "", target_facility_id: "",
  // Tentative hold (build 2): a note on the lead only, never an assignment.
  target_room_id: "", target_bed_id: "", expected_move_in_date: "",
  tentative_status: "", tentative_status_other: "",
  is_transition: false, transition_from: "", transition_to: "",
  payer_alias_id: "", payer_not_known: false, secondary_payer_alias_id: "", payer_notes: "",
  // MasterCare Long-Term: the person already lives under MasterCare Long-Term, so no referral / Wrap track.
  mc_lt_existing_resident: false, medi_cal_cin: "",
  using_agent: false, agent_payment_type: "", agent_payment_amount: "",
};

export default function LeadFormDialog({ open, onOpenChange, lead = null }) {
  const [form, setForm] = useState(empty);
  const [agentOther, setAgentOther] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();
  const isNew = !lead;
  // Duplicate person check — new leads only (the database guards INSERT).
  const dup = useDuplicatePersonCheck({
    firstName: form.first_name, lastName: form.last_name, dob: form.date_of_birth,
    enabled: open && isNew,
    onCloseForm: () => onOpenChange(false),
  });

  // Full lists, narrowed to active rows below (plus whatever this lead
  // already has saved, so an edit never silently drops an inactive choice).
  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: open,
  });

  const { data: allPayerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    enabled: open,
  });

  const facilityOptions = activeOrSaved(allFacilities, (x) => x.status === "active", [lead?.target_facility_id])
    .sort((a, b) => facilityLabel(a).localeCompare(facilityLabel(b), undefined, { numeric: true }));
  const payerOptions = activeOrSaved(allPayerAliases, (x) => x.active === true, [lead?.payer_alias_id, lead?.secondary_payer_alias_id])
    .sort((a, b) => (a.alias || "").localeCompare(b.alias || ""));
  // Transition From / To: every active payer, plus what this lead already has saved.
  const isMcLtPayer = isMCLongTermLead({ payer_alias_id: form.payer_alias_id }, allPayerAliases);
  const transitionChoices = transitionOptions(allPayerAliases, [lead?.transition_from, lead?.transition_to]);

  useEffect(() => {
    if (lead) {
      setForm({
        first_name: lead.first_name || "",
        last_name: lead.last_name || "",
        date_of_birth: lead.date_of_birth || "",
        gender: lead.gender || "",
        care_level: lead.care_level || "",
        notes: lead.notes || "",
        status: lead.status || "lead",
        source: lead.source || "",
        assigned_agent: lead.assigned_agent || "",
        source_other: lead.source_other || "",
        target_facility_id: lead.target_facility_id || "",
        target_room_id: lead.target_room_id || "",
        target_bed_id: lead.target_bed_id || "",
        expected_move_in_date: lead.expected_move_in_date || "",
        tentative_status: lead.tentative_status || "",
        tentative_status_other: lead.tentative_status_other || "",
        is_transition: !!lead.is_transition,
        transition_from: lead.transition_from || "",
        transition_to: lead.transition_to || "",
        payer_alias_id: lead.payer_alias_id || "",
        payer_not_known: !!lead.payer_not_known,
        mc_lt_existing_resident: !!lead.mc_lt_existing_resident,
        medi_cal_cin: lead.medi_cal_cin || "",
        secondary_payer_alias_id: lead.secondary_payer_alias_id || "",
        payer_notes: lead.payer_notes || "",
        using_agent: !!lead.using_agent,
        agent_payment_type: lead.agent_payment_type || "",
        agent_payment_amount: lead.agent_payment_amount ?? "",
      });
      // If existing agent doesn't match any active agent, treat as "other"
      setAgentOther("");
    } else {
      setForm(empty);
      setAgentOther("");
    }
  }, [lead, open]);

  const mutation = useMutation({
    mutationFn: (data) => lead
      ? base44.entities.Lead.update(lead.id, data)
      : base44.entities.Lead.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      // The lead page reads ["lead", id]; without this the card showed old values until it was reopened.
      if (lead?.id) qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      toast({ title: lead ? "Lead updated" : "Lead created" });
      onOpenChange(false);
    },
    // Surface the real Postgres/Supabase error instead of failing silently —
    // a swallowed rejection here is exactly what hid the bad-payload bug.
    onError: (err) => {
      console.error("Lead save failed:", err);
      // The database refused a strong duplicate: show the panel.
      if (isDuplicateError(err)) dup.checkNow();
      toast({
        title: "Couldn't save lead",
        description: err?.message || String(err),
        variant: "destructive",
      });
    },
  });

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  // Select that can be cleared back to "" via the NONE item.
  const fsNone = (field) => (v) => setForm(p => ({ ...p, [field]: v === NONE ? "" : v }));
  const formError = leadCardError(form) || leadIntakeError(form, isNew) || tentativeHoldError(form);
  // The lead's SAVED legacy source (referral, agency, website, ...) stays in
  // the list for the whole edit, so switching away and back is possible.
  const legacySource = isLegacySource(lead?.source) ? lead.source : null;

  // The Senior Advisor: a listed name, a write-in ("Other"), or the value the
  // lead already has saved (shown read-only, never rewritten by this form).
  const handleSave = async () => {
    if (isNew) {
      const { blocked } = await dup.checkNow();
      if (blocked) return;
    }
    // Resolve the free-text agent BEFORE cleaning so a blank "other" becomes null.
    const raw = { ...form };
    if (form.assigned_agent === ADVISOR_OTHER) {
      raw.assigned_agent = agentOther.trim();
    }
    // Blank strings -> null, then the lead-card rules (transition / agent /
    // source-other clearing) so the save never trips a database CHECK.
    // Tentative hold: no home -> no room, no room -> no bed (matches the CHECKs).
    if (!isMcLtPayer) raw.mc_lt_existing_resident = false;
    const data = withMcLtExistingIfSupported(
      withPayerNotKnownIfSupported(applyTentativeHoldRules(buildLeadPayload(raw)), lead), lead);
    // New leads always start in the "Lead" column with their activity/stage
    // clocks initialized so the board's touch-to-extend SLA works immediately.
    // Timestamps MUST be real ISO values (timestamptz columns) — never "now()".
    if (isNew) {
      const now = new Date().toISOString();
      data.status = "lead";
      data.last_activity_at = now;
      data.stage_entered_at = now;
      Object.assign(data, dup.overrideFields());
    }
    mutation.mutate(data);
  };

  // Select value for the Senior Advisor field. A saved value that is not on
  // the list (Mike, Sonia, ...) is its own read-only item so it stays selected.
  const savedAdvisor = lead?.assigned_agent && !isListedAdvisor(lead.assigned_agent) ? lead.assigned_agent : null;
  const advisorValue = form.assigned_agent || "";

  // Source change: derive the fee state from it. Going back to the lead's own
  // saved source restores the lead's saved fee fields (nothing is rewritten).
  const onSourceChange = (v) => setForm(p => {
    if (v === p.source) return p;
    const restore = lead && v === lead.source
      ? {
          using_agent: !!lead.using_agent,
          agent_payment_type: lead.agent_payment_type || "",
          agent_payment_amount: lead.agent_payment_amount ?? "",
          source_other: lead.source_other || "",
        }
      : { ...sourceFeePatch(v), ...(v === SOURCE_OTHER ? {} : { source_other: "" }) };
    return { ...p, source: v, ...restore };
  });
  // Fee choice is shown for an outside-company source, and for any lead that
  // already carries an outside-company fee (so saved data stays visible).
  const showFeeChoice = sourceIsOutsideCompany(form.source) || form.using_agent;

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{lead ? "Edit Lead" : "New Lead"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
          <div className="grid grid-cols-2 gap-4">
            <div><Label>First Name *</Label><Input value={form.first_name} onChange={f("first_name")} /></div>
            <div><Label>Last Name *</Label><Input value={form.last_name} onChange={f("last_name")} /></div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div><Label>Date of Birth</Label><Input type="date" value={form.date_of_birth} onChange={f("date_of_birth")} /></div>
            <div>
              <Label>Gender</Label>
              <Select value={form.gender} onValueChange={fs("gender")}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Care Level</Label>
              <Select value={form.care_level} onValueChange={fs("care_level")}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="dementia">Dementia</SelectItem>
                  <SelectItem value="palliative">Palliative</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Source{isNew ? " *" : ""}</Label>
              <Select value={form.source} onValueChange={onSourceChange}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  {/* A saved value the form no longer offers stays selectable
                      and saves back unchanged; it is never rewritten. A new
                      lead cannot choose one. */}
                  {legacySource && (
                    <SelectItem value={legacySource}>(legacy) {legacySource}</SelectItem>
                  )}
                  {[SOURCE_GROUP_NO_FEE, SOURCE_GROUP_OUTSIDE].map(group => (
                    <SelectGroup key={group}>
                      <SelectLabel>{SOURCE_GROUP_LABELS[group]}</SelectLabel>
                      {LEAD_SOURCE_OPTIONS.filter(o => o.group === group).map(o => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              {form.source === SOURCE_OTHER && (
                <Input
                  className="mt-2"
                  placeholder="Type the source name *"
                  value={form.source_other}
                  onChange={f("source_other")}
                />
              )}
            </div>
          </div>
          {showFeeChoice && (
            <div className="space-y-2 rounded-md border border-border p-3">
              <Label>Outside company fee</Label>
              <Select
                value={form.agent_payment_type}
                onValueChange={v => setForm(p => ({
                  ...p,
                  agent_payment_type: v,
                  // Choosing a fee on an outside-company source means using one.
                  using_agent: true,
                  ...(v === "other" ? {} : { agent_payment_amount: "" }),
                }))}
              >
                <SelectTrigger><SelectValue placeholder="How is the outside company paid?" /></SelectTrigger>
                <SelectContent>
                  {AGENT_PAYMENT_TYPES.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
              {form.agent_payment_type === "other" && (
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Amount *"
                  value={form.agent_payment_amount}
                  onChange={f("agent_payment_amount")}
                />
              )}
              {/* Groundwork only: a later build connects this to payouts. */}
              <p className="text-xs text-muted-foreground">{AGENT_PAYOUT_HELPER}</p>
            </div>
          )}
          <div>
            <Label>Target Home</Label>
            <Select
              value={form.target_facility_id}
              // A new home clears the tentative room/bed (they must be in that home).
              onValueChange={v => setForm(p => ({
                ...p,
                target_facility_id: v === NONE ? "" : v,
                ...((v === NONE ? "" : v) === p.target_facility_id ? {} : { target_room_id: "", target_bed_id: "", tentative_status: "", tentative_status_other: "" }),
              }))}
            >
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select home..." /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None</SelectItem>
                {facilityOptions.map(fac => (
                  <SelectItem key={fac.id} value={fac.id}>
                    {facilityLabel(fac)}{fac.status !== "active" ? " (inactive)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <TentativeHoldFields
            value={form}
            onChange={patch => setForm(p => ({ ...p, ...patch }))}
            leadId={lead?.id || null}
            enabled={open}
          />
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.is_transition}
                onCheckedChange={v => setForm(p => ({
                  ...p,
                  is_transition: v === true,
                  // Unchecking clears both ends.
                  ...(v === true ? {} : { transition_from: "", transition_to: "" }),
                }))}
              />
              Transition
            </label>
            {form.is_transition && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>From</Label>
                  <Select
                    value={form.transition_from}
                    onValueChange={v => setForm(p => ({
                      ...p,
                      transition_from: v,
                      // From and To must differ.
                      transition_to: p.transition_to === v ? "" : p.transition_to,
                    }))}
                  >
                    <SelectTrigger className="mt-1"><SelectValue placeholder="From" /></SelectTrigger>
                    <SelectContent>
                      {transitionChoices.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>To</Label>
                  <Select
                    value={form.transition_to}
                    onValueChange={fs("transition_to")}
                    disabled={!form.transition_from}
                  >
                    <SelectTrigger className="mt-1"><SelectValue placeholder="To" /></SelectTrigger>
                    <SelectContent>
                      {transitionChoices.filter(o => o !== form.transition_from).map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Primary Payer{isNew ? " *" : ""}</Label>
              {/* "Not known yet" records payer_not_known; it is never a guess. */}
              <Select
                value={form.payer_not_known ? PAYER_UNKNOWN : form.payer_alias_id}
                onValueChange={v => setForm(p => ({
                  ...p,
                  payer_alias_id: v === PAYER_UNKNOWN ? "" : v,
                  payer_not_known: v === PAYER_UNKNOWN,
                }))}
              >
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select payer..." /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={PAYER_UNKNOWN}>Not known yet</SelectItem>
                  {payerOptions.map(a => (
                    <SelectItem key={a.id} value={a.id}>{a.alias}{a.active ? "" : " (inactive)"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Secondary Payer</Label>
              <Select value={form.secondary_payer_alias_id} onValueChange={fsNone("secondary_payer_alias_id")}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select payer..." /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>None</SelectItem>
                  {payerOptions.map(a => (
                    <SelectItem key={a.id} value={a.id}>{a.alias}{a.active ? "" : " (inactive)"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {isMcLtPayer && (
            <div className="rounded-md border border-teal-200 bg-teal-50/50 p-3 space-y-2">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={form.mc_lt_existing_resident}
                  onCheckedChange={v => setForm(p => ({ ...p, mc_lt_existing_resident: v === true }))}
                />
                <span>
                  Already a MasterCare Long-Term resident
                  <span className="block text-xs text-muted-foreground">
                    Skips the MasterCare referral and Wrap steps. Only the rate letter, 602 and scorecard are needed.
                  </span>
                </span>
              </label>
            </div>
          )}
          <div>
            <Label>Medi-Cal CIN (XDJ number, optional)</Label>
            <Input value={form.medi_cal_cin} onChange={f("medi_cal_cin")} placeholder="e.g. 91234567A" />
          </div>
          <div>
            <Label>Payer Notes</Label>
            <Textarea value={form.payer_notes} onChange={f("payer_notes")} rows={2} placeholder="Anything about the payer..." />
          </div>
          <div>
            <Label>Senior Advisor</Label>
            <Select
              value={advisorValue}
              onValueChange={v => {
                setForm(p => ({ ...p, assigned_agent: v === NONE ? "" : v }));
                if (v !== ADVISOR_OTHER) setAgentOther("");
              }}
            >
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select Senior Advisor..." /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None</SelectItem>
                {/* Already saved, not on the list: shown read-only, kept as is. */}
                {savedAdvisor && <SelectItem value={savedAdvisor}>{savedAdvisor} (saved value)</SelectItem>}
                {SENIOR_ADVISORS.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
                <SelectItem value={ADVISOR_OTHER}>Other (type name)</SelectItem>
              </SelectContent>
            </Select>
            {advisorValue === ADVISOR_OTHER && (
              <Input
                className="mt-2"
                placeholder="Enter Senior Advisor name"
                value={agentOther}
                onChange={e => setAgentOther(e.target.value)}
              />
            )}
          </div>
          <div><Label>Notes</Label><Textarea value={form.notes} onChange={f("notes")} rows={3} placeholder="Any relevant notes..." /></div>
        </div>
        {isNew && <DuplicatePersonStop check={dup} />}
        {formError && <p className="text-xs text-destructive">{formError}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={handleSave}
            disabled={!form.first_name || !form.last_name || !!formError || mutation.isPending || (isNew && dup.saveBlocked)}
          >
            {mutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <DuplicateReactivateHost check={dup} />
    </>
  );
}

// Active rows, plus any row whose id this lead already has saved (shown as
// inactive), so editing a lead never silently drops an inactive choice.
function activeOrSaved(rows, isActive, savedIds) {
  const keep = new Set(savedIds.filter(Boolean));
  return rows.filter(r => isActive(r) || keep.has(r.id));
}
