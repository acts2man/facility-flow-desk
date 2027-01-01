import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pill, CheckCircle2, XCircle, AlertCircle, ChevronDown, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";
import { MAR_LOG_BUTTONS_ENABLED, canOverseerEditMar } from "@/lib/marPhase";
import PharmacyCard from "@/components/care/PharmacyCard";
import MedListImportCard from "@/components/care/MedListImportCard";
import BottleScanCard from "@/components/care/BottleScanCard";
import { canManageSensitiveResidentData } from "@/lib/permissions";
import RepositioningCard from "@/components/care/RepositioningCard";
import { useDiscardGuard } from "@/components/common/DiscardGuard";
import useFormDraft from "@/hooks/useFormDraft";
import { draftKey, isDirty, loadDraft } from "@/lib/formDraft";

const EMPTY_LOG_DRAFT = { status: "given", notes: "" };

// Resident MAR — mobile.
// MAR is implemented as `Medication` (active prescription rows) + `MedicationLog`
// (administration events). The today's-view shows each active medication with
// its latest log status today; tap to record a new admin event.

const STATUS_CONFIG = {
  given:   { label: "Given",   tone: "bg-emerald-50 text-emerald-700 border-emerald-200", icon: CheckCircle2 },
  missed:  { label: "Missed",  tone: "bg-amber-50 text-amber-700 border-amber-200",        icon: AlertCircle },
  refused: { label: "Refused", tone: "bg-red-50 text-red-700 border-red-200",              icon: XCircle },
};

function isToday(iso) {
  if (!iso) return false;
  try {
    const d = new Date(iso);
    const t = new Date();
    return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  } catch {
    return false;
  }
}

export default function MARTab({ resident }) {
  const residentId = resident?.id;
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, actualUser, actualFunctionalRole } = useAuth();
  // Phase 1 (owner decision 2026-12-02): paper is the record. The Record button is hidden for every role, and the overseer never has it.
  const isOverseer = actualFunctionalRole === "home_overseer";
  const [logFor, setLogFor] = useState(null);
  const [draft, setDraft] = useState(EMPTY_LOG_DRAFT);
  // What was typed is kept on this phone as it is typed, and comes back when the sheet is opened again.
  const uid = user?.id || user?.email || "";
  const sheetKey = logFor ? draftKey([uid, "mar-log-sheet", logFor.id]) : null;
  const sheetDraft = useFormDraft(sheetKey, draft, { enabled: !!logFor, initial: EMPTY_LOG_DRAFT, isDirty });
  const openLog = (med) => {
    const saved = loadDraftFor(uid, med.id);
    setDraft(saved ? { ...EMPTY_LOG_DRAFT, ...saved } : EMPTY_LOG_DRAFT);
    setLogFor(med);
  };
  const guard = useDiscardGuard({
    dirty: !!logFor && isDirty(draft, EMPTY_LOG_DRAFT),
    onDiscard: () => { sheetDraft.clear(); setLogFor(null); setDraft(EMPTY_LOG_DRAFT); },
  });

  const { data: medications = [], isLoading: medsLoading } = useQuery({
    queryKey: ["medications", residentId],
    queryFn: () => base44.entities.Medication.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const activeMeds = useMemo(
    () => medications.filter(m => (m.status || "active") === "active"),
    [medications],
  );

  // Pull a wider window of logs and bucket by medication id.
  const { data: logs = [], isLoading: logsLoading } = useQuery({
    queryKey: ["med-logs-resident", residentId],
    queryFn: () => base44.entities.MedicationLog.filter({ resident_id: residentId }, "-administered_at", 200),
    enabled: !!residentId,
  });
  const todayLogsByMed = useMemo(() => {
    const map = new Map();
    for (const l of logs) {
      if (!isToday(l.administered_at)) continue;
      const arr = map.get(l.medication_id) || [];
      arr.push(l);
      map.set(l.medication_id, arr);
    }
    return map;
  }, [logs]);

  const logMutation = useMutation({
    /** @param {{ medication_id: string, status: string, notes: string }} variables */
    mutationFn: (variables) => base44.entities.MedicationLog.create({
      medication_id: variables.medication_id,
      resident_id: residentId,
      administered_at: new Date().toISOString(),
      administered_by: user?.email || "",
      status: variables.status,
      ...(variables.notes?.trim() ? { notes: variables.notes.trim() } : {}),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-logs-resident", residentId] });
      sheetDraft.clear();
      setLogFor(null);
      setDraft(EMPTY_LOG_DRAFT);
      toast({ title: "Administration logged" });
    },
    onError: (err) => toast({ title: "Could not save", description: err.message, variant: "destructive" }),
  });

  // Pharmacy sits at the top in every state (loading, no medications, medications).
  const pharmacyCard = (
    <>
      <PharmacyCard residentId={residentId} variant="mobile" />
      <MedListImportCard residentId={residentId} variant="mobile" />
      <BottleScanCard residentId={residentId} medications={medications} canEdit={canManageSensitiveResidentData(actualFunctionalRole, actualUser?.role) || (isOverseer && canOverseerEditMar())} />
      <RepositioningCard residentId={residentId} variant="mobile" />
    </>
  );

  if (medsLoading || logsLoading) {
    return (
      <div className="space-y-3">
        {pharmacyCard}
        <MobileListSkeleton rows={3} height="h-24" />
      </div>
    );
  }

  if (activeMeds.length === 0) {
    return (
      <div className="space-y-3">
        {pharmacyCard}
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            icon={Pill}
            title="No active medications"
            subtitle="When a prescriber adds meds, they'll appear here."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {pharmacyCard}
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">Today's MAR</p>

      <ul className="space-y-2">
        {activeMeds.map(med => {
          const todayLogs = todayLogsByMed.get(med.id) || [];
          const latest = todayLogs[0]; // logs sorted desc
          const status = latest ? STATUS_CONFIG[latest.status] : null;
          const StatusIcon = status?.icon;
          return (
            <li key={med.id} className="bg-card border border-border rounded-xl p-3">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-md bg-primary/10 text-primary shrink-0">
                  <Pill className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-semibold text-foreground truncate flex-1">
                      {med.medication_name || "Unnamed medication"}
                    </p>
                    {status ? (
                      <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${status.tone} inline-flex items-center gap-1`}>
                        {StatusIcon ? <StatusIcon className="w-3 h-3" /> : null}
                        {status.label}
                      </span>
                    ) : (
                      <span className="text-[10px] uppercase tracking-wider bg-gray-100 text-gray-600 border border-gray-200 rounded px-1.5 py-0.5">
                        Pending
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">
                    {[med.dosage, med.frequency, med.route].filter(Boolean).join(" · ") || "No dosage info"}
                  </p>
                  {todayLogs.length > 0 ? (
                    <p className="text-[11px] text-muted-foreground mt-1">
                      {todayLogs.length} log{todayLogs.length === 1 ? "" : "s"} today
                    </p>
                  ) : null}
                </div>
              </div>

              {MAR_LOG_BUTTONS_ENABLED && !isOverseer ? (
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openLog(med)}
                    className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-xs font-medium"
                  >
                    Record administration
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {logFor ? (
        <LogSheet
          med={logFor}
          draft={draft}
          setDraft={setDraft}
          onCancel={guard.requestClose}
          onSubmit={() => logMutation.mutate({ medication_id: logFor.id, status: draft.status, notes: draft.notes })}
          pending={logMutation.isPending}
        />
      ) : null}
      {guard.prompt}
    </div>
  );
}

function loadDraftFor(uid, medId) {
  return loadDraft(draftKey([uid, "mar-log-sheet", medId]));
}

function LogSheet({ med, draft, setDraft, onCancel, onSubmit, pending }) {
  return (
    <>
      {/* A tap on the dark area does nothing: a stray touch must not throw away what was typed. Close with the X or Cancel. */}
      <div className="fixed inset-0 z-40 bg-black/40" aria-hidden="true" data-testid="log-sheet-backdrop" />
      <div
        role="dialog"
        aria-label="Log administration"
        className="fixed left-0 right-0 z-50 bg-card border-t border-border rounded-t-2xl shadow-2xl"
        style={{ bottom: 0, paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="px-5 pt-4 pb-2 border-b border-border relative">
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="absolute right-3 top-3 h-11 w-11 flex items-center justify-center rounded-md text-muted-foreground"
          >
            <X className="w-4 h-4" />
          </button>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Log administration</p>
          <h3 className="text-sm font-semibold text-foreground mt-0.5 truncate">{med.medication_name}</h3>
          <p className="text-xs text-muted-foreground truncate">
            {[med.dosage, med.frequency, med.route].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className="px-5 py-4 space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {(["given", "missed", "refused"]).map(s => {
              const cfg = STATUS_CONFIG[s];
              const Icon = cfg.icon;
              const active = draft.status === s;
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => setDraft(d => ({ ...d, status: s }))}
                  aria-pressed={active}
                  className={`min-h-[56px] flex flex-col items-center justify-center gap-1 rounded-md border transition-colors ${
                    active ? cfg.tone : "bg-card border-border text-foreground/80"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="text-xs font-medium">{cfg.label}</span>
                </button>
              );
            })}
          </div>

          {draft.status !== "given" ? (
            <div>
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Reason / notes</p>
              <input
                value={draft.notes}
                onChange={e => setDraft(d => ({ ...d, notes: e.target.value }))}
                placeholder={draft.status === "refused" ? "Why was it refused?" : "Reason missed"}
                className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
          ) : null}

          <p className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
            <ChevronDown className="w-3 h-3 rotate-180" />
            Time-stamps to right now on save.
          </p>
        </div>
        <div className="px-5 py-3 border-t border-border flex items-center gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={pending || (draft.status !== "given" && !draft.notes.trim())}
            className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
          >
            {pending ? "Saving…" : "Record"}
          </button>
        </div>
      </div>
    </>
  );
}
