import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X, ChevronLeft, ChevronRight, AlertTriangle, Camera as CameraIcon } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import VoiceToTextButton from "@/components/mobile/VoiceToTextButton";

// Mobile incident-report wizard.
//
// Backed by `IncidentReport` entity. Field shape inferred from the existing
// desktop `IncidentsTab.jsx`:
//   client_profile_id, incident_type, description, status, billing_signal,
//   care_home_id, reported_by, reported_at.
//
// IMPORTANT — Photos are NOT in scope for this wizard. The IncidentReport
// entity has no photo_urls / attachments field; CommunicationAttachment is
// scoped to email threads, not incidents. The brief's photo step is
// documented as a follow-up in MOBILE_CHANGELOG.md (Phase 4) and a
// placeholder card explains the gap to users mid-flow rather than hiding it.
//
// Steps:
//   1. Type + reported_at (required)
//   2. Description with voice-to-text (required)
//   3. Billing signal (optional)
//   4. Photos (deferred — placeholder card)
//   5. Review & submit
//
// Drafts auto-save to localStorage so users can return to a half-finished
// incident. Key is scoped to (resident_id) so different residents don't
// collide.

const INCIDENT_TYPES = [
  { value: "fall",            label: "Fall" },
  { value: "awol",            label: "AWOL" },
  { value: "hospitalization", label: "Hospitalization" },
  { value: "behavioral",      label: "Behavioral" },
  { value: "medication",      label: "Medication" },
  { value: "injury",          label: "Injury / Skin" },
  { value: "death",           label: "Death" },
  { value: "other",           label: "Other" },
];

const BILLING_SIGNALS = [
  { value: "none",             label: "No billing change" },
  { value: "pause_billing",    label: "Pause billing" },
  { value: "prorate_service",  label: "Prorate service" },
  { value: "resume_billing",   label: "Resume billing" },
];

const STEPS = ["Type", "Description", "Billing", "Photos", "Review"];

function draftKey(residentId) {
  return `mobile-incident-draft:${residentId || "anon"}`;
}

function emptyDraft() {
  return {
    incident_type: "",
    reported_at: new Date().toISOString().slice(0, 16),
    description: "",
    billing_signal: "none",
  };
}

export default function IncidentReportWizard({ open, onOpenChange, residentId, residentName, careHomeId }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(emptyDraft);
  const liveDescRef = useRef("");

  // Hydrate from localStorage when the wizard opens.
  useEffect(() => {
    if (!open) return;
    try {
      const raw = localStorage.getItem(draftKey(residentId));
      if (raw) {
        const parsed = JSON.parse(raw);
        setForm({ ...emptyDraft(), ...parsed });
      } else {
        setForm(emptyDraft());
      }
    } catch {
      setForm(emptyDraft());
    }
    setStep(0);
    liveDescRef.current = "";
  }, [open, residentId]);

  // Auto-save draft every keystroke while open.
  useEffect(() => {
    if (!open) return;
    try {
      localStorage.setItem(draftKey(residentId), JSON.stringify(form));
    } catch {
      // Ignore — quota or unavailable storage shouldn't block the form.
    }
  }, [form, open, residentId]);

  const clearDraft = () => {
    try {
      localStorage.removeItem(draftKey(residentId));
    } catch {
      // noop
    }
  };

  const close = () => {
    onOpenChange(false);
  };

  const create = useMutation({
    mutationFn: () => base44.entities.IncidentReport.create({
      client_profile_id: residentId,
      incident_type: form.incident_type,
      description: form.description.trim(),
      status: "open",
      billing_signal: form.billing_signal,
      ...(careHomeId ? { care_home_id: careHomeId } : {}),
      reported_by: user?.email || undefined,
      reported_at: form.reported_at ? new Date(form.reported_at).toISOString() : new Date().toISOString(),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents-open"] });
      qc.invalidateQueries({ queryKey: ["incidents-by-resident", residentId] });
      clearDraft();
      toast({ title: "Incident reported", description: residentName ? `For ${residentName}` : undefined });
      close();
    },
    onError: (err) => toast({ title: "Could not save", description: err.message, variant: "destructive" }),
  });

  if (!open) return null;

  // Validation per step (enables / disables Next).
  const canAdvance = (() => {
    if (step === 0) return !!form.incident_type && !!form.reported_at;
    if (step === 1) return form.description.trim().length >= 3;
    return true;
  })();

  const next = () => {
    if (step < STEPS.length - 1) setStep(s => s + 1);
  };
  const prev = () => {
    if (step > 0) setStep(s => s - 1);
  };

  const onDescTranscript = (chunk) => {
    setForm(prev => {
      const base = liveDescRef.current
        ? prev.description.slice(0, prev.description.length - liveDescRef.current.length)
        : prev.description;
      liveDescRef.current = chunk;
      const sep = base && !base.endsWith(" ") && !base.endsWith("\n") ? " " : "";
      return { ...prev, description: `${base}${sep}${chunk}` };
    });
  };
  const onDescCommit = () => { liveDescRef.current = ""; };

  // Full-screen overlay — sits above the mobile shell and tab bar.
  return (
    <div
      role="dialog"
      aria-label="Report incident"
      className="fixed inset-0 z-50 bg-background flex flex-col"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      {/* Header */}
      <div className="h-14 px-2 flex items-center gap-2 border-b border-border">
        <button
          type="button"
          onClick={close}
          aria-label="Close"
          className="h-11 w-11 inline-flex items-center justify-center rounded-md text-foreground hover:bg-accent"
        >
          <X className="w-5 h-5" />
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground truncate">Report incident</p>
          <p className="text-[11px] text-muted-foreground truncate">
            {residentName || "Resident"} · Draft auto-saved
          </p>
        </div>
      </div>

      {/* Progress dots */}
      <div className="px-5 py-3 flex items-center gap-1.5">
        {STEPS.map((label, idx) => (
          <div key={label} className="flex items-center gap-1.5 flex-1">
            <div
              className={`h-1.5 rounded-full transition-colors flex-1 ${
                idx <= step ? "bg-primary" : "bg-muted"
              }`}
              aria-hidden="true"
            />
          </div>
        ))}
      </div>

      <p className="px-5 -mt-1 text-[11px] uppercase tracking-wider text-muted-foreground">
        Step {step + 1} of {STEPS.length} · {STEPS[step]}
      </p>

      {/* Body */}
      <div className="flex-1 overflow-y-auto mobile-scroll px-5 pt-3 pb-4">
        {step === 0 ? (
          <StepType form={form} setForm={setForm} />
        ) : step === 1 ? (
          <StepDescription
            form={form}
            setForm={setForm}
            onTranscript={onDescTranscript}
            onCommit={onDescCommit}
          />
        ) : step === 2 ? (
          <StepBilling form={form} setForm={setForm} />
        ) : step === 3 ? (
          <StepPhotos />
        ) : (
          <StepReview form={form} residentName={residentName} />
        )}
      </div>

      {/* Footer */}
      <div className="px-5 py-3 border-t border-border flex items-center gap-3">
        <button
          type="button"
          onClick={prev}
          disabled={step === 0}
          className="min-h-[44px] px-4 rounded-md border border-border bg-card text-sm font-medium text-foreground disabled:opacity-40 inline-flex items-center gap-1.5"
        >
          <ChevronLeft className="w-4 h-4" />
          Back
        </button>
        {step < STEPS.length - 1 ? (
          <button
            type="button"
            onClick={next}
            disabled={!canAdvance}
            className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
          >
            Next
            <ChevronRight className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => create.mutate()}
            disabled={create.isPending}
            className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
          >
            {create.isPending ? "Submitting…" : "Submit incident"}
          </button>
        )}
      </div>
    </div>
  );
}

function StepType({ form, setForm }) {
  return (
    <div className="space-y-4">
      <div>
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Incident type</p>
        <div className="grid grid-cols-2 gap-2">
          {INCIDENT_TYPES.map(t => {
            const active = form.incident_type === t.value;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => setForm(f => ({ ...f, incident_type: t.value }))}
                aria-pressed={active}
                className={`min-h-[44px] rounded-md text-sm font-medium border transition-colors ${
                  active
                    ? "bg-primary/10 border-primary text-primary"
                    : "bg-card border-border text-foreground/80"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Date & time</p>
        <input
          type="datetime-local"
          value={form.reported_at}
          onChange={e => setForm(f => ({ ...f, reported_at: e.target.value }))}
          className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      </div>
    </div>
  );
}

function StepDescription({ form, setForm, onTranscript, onCommit }) {
  return (
    <div className="space-y-2">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Description *</p>
      <div className="flex items-start gap-2">
        <textarea
          value={form.description}
          onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
          placeholder="What happened? Be specific — who, what, when, where, and any witnesses."
          className="flex-1 min-h-[220px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-y focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <VoiceToTextButton onTranscript={onTranscript} onCommit={onCommit} />
      </div>
      <p className="text-[11px] text-muted-foreground">
        Witnesses and notifications aren't separate fields on the IncidentReport entity yet — include
        them inline in the description until that's modeled.
      </p>
    </div>
  );
}

function StepBilling({ form, setForm }) {
  return (
    <div className="space-y-3">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Billing impact (optional)</p>
      <div className="space-y-2">
        {BILLING_SIGNALS.map(b => {
          const active = form.billing_signal === b.value;
          return (
            <button
              key={b.value}
              type="button"
              onClick={() => setForm(f => ({ ...f, billing_signal: b.value }))}
              aria-pressed={active}
              className={`w-full min-h-[44px] text-left px-4 rounded-md border text-sm transition-colors ${
                active
                  ? "bg-primary/10 border-primary text-primary"
                  : "bg-card border-border text-foreground/80"
              }`}
            >
              {b.label}
            </button>
          );
        })}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Accounting will review the billing signal alongside the incident.
      </p>
    </div>
  );
}

function StepPhotos() {
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 flex items-start gap-3">
      <CameraIcon className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
      <div>
        <p className="text-sm font-semibold text-amber-900">Photo upload coming soon</p>
        <p className="text-xs text-amber-800/90 mt-1 leading-relaxed">
          The IncidentReport entity doesn't store photo URLs yet. Once that field
          is added, this step will use the camera and queue uploads on submit.
          Until then, please save photos to your device and attach them via the
          care home's existing process.
        </p>
      </div>
    </div>
  );
}

function StepReview({ form, residentName }) {
  const typeLabel = INCIDENT_TYPES.find(t => t.value === form.incident_type)?.label || form.incident_type || "—";
  const billingLabel = BILLING_SIGNALS.find(b => b.value === form.billing_signal)?.label || "—";
  return (
    <div className="space-y-3">
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-2">
          <AlertTriangle className="w-4 h-4 text-destructive" />
          <p className="text-sm font-semibold text-foreground">Review and submit</p>
        </div>
        <dl className="text-sm space-y-2">
          <Row label="Resident" value={residentName || "—"} />
          <Row label="Type" value={typeLabel} />
          <Row label="When" value={form.reported_at ? new Date(form.reported_at).toLocaleString() : "—"} />
          <Row label="Billing" value={billingLabel} />
        </dl>
      </div>
      <div>
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Description</p>
        <p className="text-sm text-foreground whitespace-pre-wrap bg-card border border-border rounded-xl p-3">
          {form.description || "—"}
        </p>
      </div>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-start gap-3">
      <dt className="w-20 shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="flex-1 text-sm text-foreground">{value}</dd>
    </div>
  );
}
