import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, User, Phone, Stethoscope, Target, ChevronDown, ChevronUp, Building2, CheckCircle2, XCircle, Wallet } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { useFacilityMatching } from "@/hooks/useFacilityMatching";
import { scoreBadge } from "@/lib/matchingEngine";
import { PIPELINE_STAGES } from "@/lib/assessmentPipeline";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import { sourceLabel, transitionLabel, agentUseLabel, facilityLabel, AGENT_PAYOUT_HELPER, leadMissingPayer } from "@/lib/leadCardFields";
import { listAll } from "@/lib/paginatedFetch";
import TentativeHoldSummary from "@/components/leads/TentativeHoldSummary";
import TentativeHoldDialog from "@/components/leads/TentativeHoldDialog";

// Mobile lead detail.
// Stacked sections (the brief explicitly listed: Contact, Source, Care Needs,
// Assessments, Matching, Notes). Each section is a Card. Matching runs via
// useFacilityMatching() — same logic the desktop /facility-matching page uses,
// no algorithm reimplementation.
//
// Matching requires a Resident. For leads that haven't been converted yet,
// we fall back to using PreAssessment data directly when a Resident isn't
// available. Per Phase 5 audit, scoreResident takes the resident + the
// complete PreAssessment, so we surface a "Run matching" button only when
// there's enough data to call the engine.

const FLAG_KEYS = [
  "wound_care", "oxygen", "catheter", "hospice", "dialysis", "two_person_transfer",
  "fall_risk", "wandering", "aggressive", "tube_feeding", "dementia", "alzheimers",
];

function Section({ icon: Icon, title, children }) {
  return (
    <div className="bg-card border border-border rounded-xl p-4">
      <div className="flex items-center gap-2 mb-2">
        <Icon className="w-4 h-4 text-primary" />
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      </div>
      {children}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <p className="w-24 shrink-0 text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="flex-1 text-sm text-foreground break-words">{value || "—"}</p>
    </div>
  );
}

function StatusChip({ status }) {
  const cfg = PIPELINE_STAGES.find(s => s.key === status);
  const label = cfg?.label
    || (status === "placed" ? "Placed" : status === "closed_lost" ? "Closed lost" : status || "—");
  const color = cfg?.color
    || (status === "placed" ? "bg-emerald-100 text-emerald-700"
      : status === "closed_lost" ? "bg-red-100 text-red-700"
      : "bg-gray-100 text-gray-700");
  return (
    <span className={`text-[10px] uppercase tracking-wider rounded px-1.5 py-0.5 ${color}`}>
      {label}
    </span>
  );
}

export default function MobileLeadDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [matchingExpanded, setMatchingExpanded] = useState(false);
  const [holdOpen, setHoldOpen] = useState(false);

  const { data: lead, isLoading: leadLoading } = useQuery({
    queryKey: ["lead", id],
    queryFn: () => base44.entities.Lead.get(id),
    enabled: !!id,
  });

  // For matching: if the lead has been converted to a resident, use that.
  // Otherwise fall back to a synthetic { id: lead.id, gender, ... } object so
  // the engine has something to score.
  const { data: residents = [] } = useQuery({
    queryKey: ["residents"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const linkedResident = useMemo(() => {
    if (!lead) return null;
    if (lead.converted_resident_id) {
      return residents.find(r => r.id === lead.converted_resident_id) || null;
    }
    return null;
  }, [lead, residents]);

  // PreAssessment for the lead's resident (if linked).
  const { data: preAssessments = [] } = useQuery({
    queryKey: ["pre-assessments"],
    queryFn: () => base44.entities.PreAssessment.list(),
  });
  const preAssessment = useMemo(() => {
    if (!lead) return null;
    return preAssessments.find(p => p.lead_id === lead.id || p.resident_id === linkedResident?.id) || null;
  }, [lead, preAssessments, linkedResident]);

  // Lead-card groundwork lookups (target home + payer names, read-only).
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  // Tentative hold labels (room number / bed label).
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => listAll("Room") });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => listAll("Bed") });

  const fullName = lead
    ? (lead.full_name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Lead")
    : "Lead";
  useMobileTitle(fullName);

  // Run matching only when we can hand the engine a resident.
  const matchSource = linkedResident
    || (lead ? { id: lead.id, full_name: fullName, gender: lead.gender } : null);
  const { results, isLoading: matchingLoading } = useFacilityMatching({
    resident: matchingExpanded ? matchSource : null,
    options: {},
  });

  const flagsDetected = useMemo(() => {
    if (!preAssessment) return [];
    return FLAG_KEYS.filter(k => preAssessment[`flag_${k}`]);
  }, [preAssessment]);

  if (leadLoading || !lead) {
    return (
      <div className="space-y-3 animate-pulse">
        <div className="h-24 bg-muted rounded-xl" />
        <div className="h-40 bg-muted rounded-xl" />
        <div className="h-40 bg-muted rounded-xl" />
      </div>
    );
  }

  return (
    <>
      {/* Header */}
      <div className="bg-card border border-border rounded-xl p-4 mb-3">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => navigate("/pipeline")}
            aria-label="Back to pipeline"
            className="h-11 w-11 -ml-2 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
            <User className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground truncate">{fullName}</h1>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <StatusChip status={lead.status} />
              {lead.scheduled_move_in ? (
                <span className="text-[11px] text-muted-foreground">
                  Move-in {format(parseISO(lead.scheduled_move_in), "MMM d")}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        {/* Contact */}
        <Section icon={Phone} title="Contact">
          <Row label="Phone" value={lead.phone} />
          <Row label="Email" value={lead.email} />
          {linkedResident ? (
            <Row label="Resident" value={
              <a className="text-primary underline" href={`/residents/${linkedResident.id}`}>
                Open resident profile →
              </a>
            } />
          ) : null}
        </Section>

        {/* Source */}
        <Section icon={Building2} title="Source">
          <Row label="Source" value={sourceLabel(lead) || <span className="text-amber-700 font-medium">Set source</span>} />
          <Row label="Referred by" value={lead.referred_by || preAssessment?.referred_by} />
          <Row
            label="Created"
            value={lead.created_date ? format(parseISO(lead.created_date), "MMM d, yyyy") : null}
          />
        </Section>

        {/* Placement & payer (lead-card groundwork, read-only). Agent use is
            recorded for a later payout build; nothing is paid from it here. */}
        <Section icon={Wallet} title="Placement & payer">
          <Row label="Target home" value={facilityLabel(facilities.find(f => f.id === lead.target_facility_id))} />
          <div className="py-1.5">
            <TentativeHoldSummary lead={lead} facilities={facilities} rooms={rooms} beds={beds} onEdit={() => setHoldOpen(true)} />
          </div>
          <Row label="Transition" value={transitionLabel(lead) || "No"} />
          <Row
            label="Primary payer"
            value={lead.payer_not_known
              ? "Not known yet"
              : (payerAliases.find(a => a.id === lead.payer_alias_id)?.alias
                || (leadMissingPayer(lead) ? <span className="text-amber-700 font-medium">Set payer</span> : null))}
          />
          <Row label="Secondary" value={payerAliases.find(a => a.id === lead.secondary_payer_alias_id)?.alias} />
          {lead.payer_notes ? <Row label="Payer notes" value={<span className="whitespace-pre-wrap">{lead.payer_notes}</span>} /> : null}
          <Row label="Agent" value={agentUseLabel(lead)} />
          {lead.using_agent ? <p className="text-[11px] text-muted-foreground mt-1">{AGENT_PAYOUT_HELPER}</p> : null}
        </Section>

        {/* Care needs */}
        <Section icon={Stethoscope} title="Care needs">
          {preAssessment ? (
            <>
              <Row label="Primary dx" value={preAssessment.primary_diagnosis} />
              <Row label="Secondary" value={preAssessment.secondary_diagnoses} />
              <Row
                label="Flags"
                value={flagsDetected.length > 0 ? (
                  <span className="inline-flex flex-wrap gap-1">
                    {flagsDetected.map(f => (
                      <span
                        key={f}
                        className="text-[10px] uppercase tracking-wider bg-amber-50 text-amber-800 border border-amber-200 rounded px-1.5 py-0.5"
                      >
                        {f.replace(/_/g, " ")}
                      </span>
                    ))}
                  </span>
                ) : "None"}
              />
            </>
          ) : (
            <MobileEmptyState
              title="No pre-assessment yet"
              subtitle="Complete the pre-assessment from the desktop pipeline to populate care needs."
            />
          )}
        </Section>

        {/* Assessments */}
        <Section icon={Stethoscope} title="Assessments">
          <Row
            label="Pre-assess"
            value={preAssessment?.status === "complete"
              ? `Complete${preAssessment.assessed_at ? ` · ${format(parseISO(preAssessment.assessed_at), "MMM d")}` : ""}`
              : preAssessment ? "Draft" : "Not started"}
          />
          {/* In-person and decision live on separate entities not joined here.
              Pointer to desktop for the full scheduling UI. */}
          <p className="text-[11px] text-muted-foreground mt-2">
            Scheduling and decision forms live in the desktop pipeline today.
          </p>
        </Section>

        {/* Matching */}
        <Section icon={Target} title="Matching">
          {!matchingExpanded ? (
            <button
              type="button"
              onClick={() => setMatchingExpanded(true)}
              className="w-full min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium"
            >
              {linkedResident ? "Run match against resident" : "Run match (lead data)"}
            </button>
          ) : matchingLoading || !results ? (
            <p className="text-xs text-muted-foreground">Scoring facilities…</p>
          ) : (
            <MatchResults
              results={results}
              onCollapse={() => setMatchingExpanded(false)}
            />
          )}
        </Section>

        {/* Notes */}
        <Section icon={Phone} title="Notes">
          {preAssessment?.summary_notes || preAssessment?.internal_agent_notes ? (
            <>
              {preAssessment.summary_notes ? (
                <div className="mb-2">
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-0.5">Summary</p>
                  <p className="text-sm text-foreground whitespace-pre-wrap">{preAssessment.summary_notes}</p>
                </div>
              ) : null}
              {preAssessment.internal_agent_notes ? (
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-0.5">Agent notes</p>
                  <p className="text-sm text-foreground whitespace-pre-wrap">{preAssessment.internal_agent_notes}</p>
                </div>
              ) : null}
            </>
          ) : (
            <MobileEmptyState title="No notes yet" subtitle="Add notes during pre-assessment." />
          )}
        </Section>
      </div>
      <TentativeHoldDialog open={holdOpen} onOpenChange={setHoldOpen} lead={lead} />
    </>
  );
}

function MatchResults({ results, onCollapse }) {
  const matches = results.filter(r => r.isMatch);
  const others = results.filter(r => !r.isMatch).slice(0, 3);
  return (
    <div className="space-y-2">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
        {matches.length} match{matches.length === 1 ? "" : "es"} of {results.length} facilities scored
      </p>
      {matches.length === 0 && others.length === 0 ? (
        <MobileEmptyState title="No facilities to score" subtitle="Add at least one Facility to the system." />
      ) : null}

      {matches.map(r => <MatchRow key={r.facility.id} result={r} />)}
      {others.length > 0 ? (
        <>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground mt-3">
            Not matching
          </p>
          {others.map(r => <MatchRow key={r.facility.id} result={r} />)}
        </>
      ) : null}

      <button
        type="button"
        onClick={onCollapse}
        className="w-full mt-2 min-h-[40px] rounded-md border border-border bg-card text-xs font-medium text-foreground"
      >
        Hide matches
      </button>
    </div>
  );
}

function MatchRow({ result }) {
  const [open, setOpen] = useState(false);
  const { facility, score, isMatch, availableBeds, breakdown, issues, summary, rank } = result;
  const badge = scoreBadge(result);
  return (
    <div className="bg-background border border-border rounded-md">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full px-3 py-2.5 flex items-center gap-2"
      >
        {isMatch ? (
          <span className="w-7 h-7 rounded-full bg-primary/15 text-primary text-[11px] font-bold inline-flex items-center justify-center shrink-0">
            #{rank}
          </span>
        ) : (
          <XCircle className="w-5 h-5 text-muted-foreground shrink-0" />
        )}
        <div className="flex-1 min-w-0 text-left">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-foreground truncate flex-1">
              {facility.name.replace(/^#\d+\s*/, "")}
            </p>
            <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${badge.color}`}>
              {badge.label}
            </span>
          </div>
          {isMatch ? (
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {availableBeds} open · {summary.occupied}/{summary.totalBeds} occupied
            </p>
          ) : null}
        </div>
        {open ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
      </button>
      {open ? (
        <div className="px-3 pb-3 border-t border-border space-y-1.5">
          {issues.length > 0 ? (
            <ul className="space-y-1 mt-2">
              {issues.map((iss, i) => (
                <li key={i} className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                  {iss}
                </li>
              ))}
            </ul>
          ) : null}
          {breakdown.length > 0 ? (
            <div className="mt-2 space-y-1">
              {breakdown.map((b, i) => (
                <div key={i} className="flex items-center justify-between text-[11px]">
                  <span className="text-foreground">
                    {b.label} <span className="text-muted-foreground">— {b.note}</span>
                  </span>
                  <span className={`tabular-nums font-semibold ${b.points > 0 ? "text-emerald-600" : b.points < 0 ? "text-red-600" : "text-muted-foreground"}`}>
                    {b.points > 0 ? `+${b.points}` : b.points === 0 ? "—" : b.points}
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between text-xs font-bold border-t border-border pt-1.5 mt-1.5">
                <span>Total</span>
                <span className="inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-primary" />
                  {score}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
