import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, addMonths } from "date-fns";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { useActor } from "@/hooks/useActor";
import { Link } from "react-router-dom";
import { normalizeStatus } from "@/lib/assessmentPipeline";
import { sourceLabel } from "@/lib/leadCardFields";

// Default recheck horizon (months) for a prohibited condition with no
// recheck_months value of its own.
const DEFAULT_RECHECK_MONTHS = 4;

// Empty strings must not reach date/number/CHECK columns — send null instead.
const orNull = (v) => (typeof v === "string" && v.trim() === "" ? null : v);

// Stage 1 Pre-Assessment "pre-screen": a fast gate, separate from Nina's full
// PreAssessmentForm (Stage 2). Captures identity/insurance/income onto the lead,
// runs the Title 22 condition screen, syncs LeadCondition, computes
// screening_result, and routes the lead (prohibited -> On Hold–Recheck;
// restricted/pass -> Full Assessment). Mobile-first single column.
// viewOnly: read the saved Pre-Assessment (the placement approval task). Everything is disabled and there is no Save.
export default function PreScreen({ open, onOpenChange, lead, viewOnly = false }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole } = useActor();

  const [identity, setIdentity] = useState({
    first_name: "", last_name: "", date_of_birth: "", gender: "",
    insurance_provider: "", insurance_id: "", medi_cal_cin: "", medi_cal_case_number: "",
    income_monthly: "", income_source: "",
  });
  // code -> { checked, detail }
  const [conditions, setConditions] = useState({});
  const [resultBanner, setResultBanner] = useState(null);

  const { data: title22 = [] } = useQuery({
    queryKey: ["title22-conditions"],
    queryFn: () => base44.entities.Title22Condition.list(),
    enabled: open,
  });

  const { data: existingConditions = [] } = useQuery({
    queryKey: ["lead-conditions", lead?.id],
    queryFn: () => base44.entities.LeadCondition.filter({ lead_id: lead.id }),
    enabled: open && !!lead?.id,
  });

  const { prohibitedRows, restrictedRows } = useMemo(() => {
    const prohibited = [];
    const restricted = [];
    for (const c of title22) {
      const cls = String(c.classification || "").toLowerCase();
      if (cls === "prohibited") prohibited.push(c);
      else if (cls === "restricted") restricted.push(c);
    }
    return { prohibitedRows: prohibited, restrictedRows: restricted };
  }, [title22]);

  // Prefill identity from the lead and pre-check conditions already on file.
  useEffect(() => {
    if (!open || !lead) return;
    setResultBanner(null);
    setIdentity({
      first_name: lead.first_name || "",
      last_name: lead.last_name || "",
      date_of_birth: lead.date_of_birth || "",
      gender: lead.gender || "",
      insurance_provider: lead.insurance_provider || "",
      insurance_id: lead.insurance_id || "",
      medi_cal_cin: lead.medi_cal_cin || "",
      medi_cal_case_number: lead.medi_cal_case_number || "",
      income_monthly: lead.income_monthly ?? "",
      income_source: lead.income_source || "",
    });
  }, [open, lead?.id]);

  useEffect(() => {
    if (!open) return;
    const map = {};
    for (const c of title22) {
      const existing = existingConditions.find((ec) => ec.condition_code === c.code);
      map[c.code] = { checked: !!existing, detail: existing?.detail || "" };
    }
    setConditions(map);
  }, [open, title22, existingConditions]);

  const setId = (field) => (e) => setIdentity((p) => ({ ...p, [field]: e.target.value }));
  const setIdV = (field) => (v) => setIdentity((p) => ({ ...p, [field]: v }));
  const toggleCond = (code) => (checked) =>
    setConditions((p) => ({ ...p, [code]: { ...p[code], checked: !!checked } }));
  const setCondDetail = (code) => (e) =>
    setConditions((p) => ({ ...p, [code]: { ...p[code], detail: e.target.value } }));

  // Live view of what's currently checked (drives inline warning + routing).
  const checkedRows = useMemo(
    () => title22.filter((c) => conditions[c.code]?.checked),
    [title22, conditions],
  );
  const anyProhibitedChecked = checkedRows.some(
    (c) => String(c.classification || "").toLowerCase() === "prohibited",
  );

  const mutation = useMutation({
    mutationFn: async () => {
      const now = new Date().toISOString();
      const checked = title22.filter((c) => conditions[c.code]?.checked);
      const prohibitedChecked = checked.filter(
        (c) => String(c.classification || "").toLowerCase() === "prohibited",
      );
      const restrictedChecked = checked.filter(
        (c) => String(c.classification || "").toLowerCase() === "restricted",
      );

      const screening_result = prohibitedChecked.length
        ? "prohibited_hold"
        : restrictedChecked.length
          ? "restricted_flagged"
          : "pass";

      // --- Sync LeadCondition: replace the lead's rows with the checked set ---
      const existing = await base44.entities.LeadCondition.filter({ lead_id: lead.id });
      for (const row of existing) {
        await base44.entities.LeadCondition.delete(row.id);
      }
      for (const c of checked) {
        await base44.entities.LeadCondition.create({
          lead_id: lead.id,
          condition_code: c.code,
          present: true,
          detail: orNull(conditions[c.code]?.detail || ""),
        });
      }

      // --- Update the lead with identity / insurance / income + result -------
      const incomeNum = identity.income_monthly === "" || identity.income_monthly === null
        ? null
        : Number(identity.income_monthly);
      const leadUpdate = {
        first_name: orNull(identity.first_name),
        last_name: orNull(identity.last_name),
        date_of_birth: orNull(identity.date_of_birth),
        gender: orNull(identity.gender),
        insurance_provider: orNull(identity.insurance_provider),
        insurance_id: orNull(identity.insurance_id),
        medi_cal_cin: orNull(identity.medi_cal_cin),
        medi_cal_case_number: orNull(identity.medi_cal_case_number),
        income_monthly: Number.isFinite(incomeNum) ? incomeNum : null,
        income_source: orNull(identity.income_source),
        screening_result,
        pre_assessment_completed_at: now,
        last_activity_at: now,
      };

      let recheckDate = null;
      if (screening_result === "prohibited_hold") {
        const months = prohibitedChecked
          .map((c) => Number(c.recheck_months))
          .filter((n) => Number.isFinite(n) && n > 0);
        const n = months.length ? Math.max(...months) : DEFAULT_RECHECK_MONTHS;
        recheckDate = format(addMonths(new Date(), n), "yyyy-MM-dd");
        leadUpdate.status = "on_hold_recheck";
        leadUpdate.recheck_due_date = recheckDate;
      } else {
        leadUpdate.status = "full_assessment";
      }

      await base44.entities.Lead.update(lead.id, leadUpdate);

      // --- Lead events (audit + routing trail) -------------------------------
      const fromStage = normalizeStatus(lead.status);
      const actor = { lead_id: lead.id, actor_user_id: actorUserId, actor_role: actorRole, occurred_at: now };
      const prohibitedLabels = prohibitedChecked.map((c) => c.label).join(", ");
      const restrictedLabels = restrictedChecked.map((c) => c.label).join(", ");

      if (screening_result === "prohibited_hold") {
        await base44.entities.LeadEvent.create({
          ...actor,
          event_type: "hold",
          reason_code: "prohibited_condition_pending",
          detail: prohibitedLabels,
          severity: "high",
        });
      } else {
        await base44.entities.LeadEvent.create({
          ...actor,
          event_type: "stage_change",
          from_stage: fromStage,
          to_stage: "full_assessment",
        });
        if (screening_result === "restricted_flagged") {
          await base44.entities.LeadEvent.create({
            ...actor,
            event_type: "flag",
            severity: "watch",
            detail: restrictedLabels,
          });
        }
      }

      return { screening_result, prohibitedLabels, recheckDate };
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      qc.invalidateQueries({ queryKey: ["lead-conditions", lead.id] });
      if (res.screening_result === "prohibited_hold") {
        // Keep the screen open and show the agent what triggered the hold.
        setResultBanner(res);
        toast({ title: "Placed On Hold – Recheck", variant: "destructive" });
      } else {
        toast({
          title: res.screening_result === "restricted_flagged"
            ? "Pre-screen saved — flagged, advanced to Full Assessment"
            : "Pre-screen passed — advanced to Full Assessment",
        });
        onOpenChange(false);
      }
    },
    onError: (err) => {
      console.error("Pre-screen save failed:", err);
      toast({ title: "Couldn't save pre-screen", description: err?.message || String(err), variant: "destructive" });
    },
  });

  const ConditionRow = ({ c }) => {
    const state = conditions[c.code] || {};
    const isProhibited = String(c.classification || "").toLowerCase() === "prohibited";
    return (
      <div className="rounded-lg border border-border p-3">
        <label className="flex items-start gap-3 cursor-pointer">
          <Checkbox
            className="h-5 w-5 mt-0.5"
            checked={!!state.checked}
            onCheckedChange={toggleCond(c.code)}
          />
          <span className="text-sm font-medium text-foreground">{c.label}</span>
        </label>
        {state.checked && (
          <>
            {isProhibited && (
              <div className="flex items-start gap-2 mt-2 rounded-md bg-red-50 text-red-700 px-2.5 py-1.5 text-xs">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>Prohibited condition — this lead will be placed On Hold–Recheck on save.</span>
              </div>
            )}
            <Textarea
              value={state.detail || ""}
              onChange={setCondDetail(c.code)}
              placeholder="Detail (optional)"
              className="mt-2 min-h-[60px] text-base"
            />
          </>
        )}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[92vh] flex flex-col p-0">
        <DialogHeader className="px-4 pt-4">
          <DialogTitle>{viewOnly ? "Pre-Assessment (view only)" : "Pre-Assessment Pre-Screen"}</DialogTitle>
        </DialogHeader>

        <fieldset disabled={viewOnly} className="overflow-y-auto flex-1 px-4 pb-2 space-y-6 min-w-0 min-h-0 border-0 m-0">
          {resultBanner && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-1">
              <div className="flex items-center gap-2 text-amber-800 font-semibold text-sm">
                <ShieldAlert className="w-4 h-4" />On Hold – Recheck
              </div>
              <p className="text-sm text-amber-800">
                Triggered by: <span className="font-medium">{resultBanner.prohibitedLabels}</span>
              </p>
              <p className="text-sm text-amber-800">
                Recheck due: <span className="font-medium">{resultBanner.recheckDate}</span>
              </p>
            </div>
          )}

          {/* A) Identity */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Identity</h3>
            <Field label="First Name"><Input className="h-12 text-base" value={identity.first_name} onChange={setId("first_name")} /></Field>
            <Field label="Last Name"><Input className="h-12 text-base" value={identity.last_name} onChange={setId("last_name")} /></Field>
            <Field label="Date of Birth"><Input type="date" className="h-12 text-base" value={identity.date_of_birth} onChange={setId("date_of_birth")} /></Field>
            <Field label="Gender">
              <Select value={identity.gender} onValueChange={setIdV("gender")}>
                <SelectTrigger className="h-12 text-base"><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {/* The lead card is the ONLY place the source is edited. This screen
                shows it read-only and never writes lead.source, source_other,
                using_agent or any agent-fee field. */}
            <Field label="Source of Referral">
              <div className="rounded-md border border-border bg-muted/40 px-3 py-3 text-base">
                {sourceLabel(lead) || <span className="text-amber-700">Not set - set it on the lead card</span>}
              </div>
              {!viewOnly && (
                <Link
                  to={`/leads/${lead.id}`}
                  onClick={() => onOpenChange(false)}
                  className="mt-1 inline-block text-sm text-primary underline"
                >
                  Change on lead card
                </Link>
              )}
            </Field>
          </section>

          {/* B) Health-condition screen (the gate) */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Health-Condition Screen</h3>
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-red-600">Prohibited</p>
              {prohibitedRows.length === 0 && <p className="text-xs text-muted-foreground">No prohibited conditions configured.</p>}
              {prohibitedRows.map((c) => <ConditionRow key={c.code} c={c} />)}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-600">Restricted</p>
              {restrictedRows.length === 0 && <p className="text-xs text-muted-foreground">No restricted conditions configured.</p>}
              {restrictedRows.map((c) => <ConditionRow key={c.code} c={c} />)}
            </div>
          </section>

          {/* C) Insurance / eligibility */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Insurance / Eligibility</h3>
            <Field label="Insurance Provider"><Input className="h-12 text-base" value={identity.insurance_provider} onChange={setId("insurance_provider")} /></Field>
            <Field label="Insurance ID"><Input className="h-12 text-base" value={identity.insurance_id} onChange={setId("insurance_id")} /></Field>
            <Field label="Medi-Cal CIN"><Input className="h-12 text-base" value={identity.medi_cal_cin} onChange={setId("medi_cal_cin")} /></Field>
            <Field label="Medi-Cal Case Number"><Input className="h-12 text-base" value={identity.medi_cal_case_number} onChange={setId("medi_cal_case_number")} /></Field>
          </section>

          {/* D) Income */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Income</h3>
            <Field label="Monthly Income ($)"><Input type="number" inputMode="decimal" className="h-12 text-base" value={identity.income_monthly} onChange={setId("income_monthly")} /></Field>
            <Field label="Income Source"><Input className="h-12 text-base" value={identity.income_source} onChange={setId("income_source")} /></Field>
          </section>
        </fieldset>

        {/* Sticky footer */}
        <DialogFooter className="px-4 py-3 border-t border-border bg-background">
          {resultBanner || viewOnly ? (
            <Button size="lg" className="h-12 w-full text-base" onClick={() => onOpenChange(false)}>Close</Button>
          ) : (
            <div className="flex gap-2 w-full">
              <Button size="lg" variant="outline" className="h-12 flex-1 text-base" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                size="lg"
                className={`h-12 flex-1 text-base ${anyProhibitedChecked ? "bg-red-600 hover:bg-red-700 text-white" : ""}`}
                disabled={mutation.isPending}
                onClick={() => mutation.mutate()}
              >
                {mutation.isPending ? "Saving…" : anyProhibitedChecked ? "Save → On Hold" : "Save Pre-Screen"}
              </Button>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }) {
  return <div className="space-y-1.5"><Label className="text-sm">{label}</Label>{children}</div>;
}
