// Shared duplicate person panel for the four create paths (new lead, convert
// lead to resident, new resident dialog, Residents quick-add). State lives in
// useDuplicatePersonCheck(); this file only renders it.
//
//   strong match -> red panel, Save locked until the user picks one of the two
//                   acknowledgements (a different person, or the same person
//                   returning to our care) and gives a reason
//   weak match   -> yellow warning, never blocks
//
// <DuplicateReactivateHost> must be rendered OUTSIDE the form's <Dialog> so
// the reactivation wizard survives the form closing.
import React from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import ReactivateResidentDialog from "@/components/residents/ReactivateResidentDialog";
import { useAuth } from "@/lib/AuthContext";
import { canReactivateResident } from "@/lib/permissions";
import { OVERRIDE_DIFFERENT, OVERRIDE_KINDS, formatDob, matchLink, matchStatusLine, returningOverrideApplies } from "@/lib/duplicateCheck";

function MatchRow({ m, strong, canReactivate, onReactivate }) {
  const isDischarged = m.kind === "resident" && m.status === "discharged";
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 py-2 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-medium text-foreground">{m.display_name}</p>
        <p className="text-xs text-muted-foreground">DOB {formatDob(m.date_of_birth)} · {matchStatusLine(m)}</p>
        {strong && m.match_reasons?.length > 0 && (
          <p className="text-[11px] text-muted-foreground mt-0.5">{m.match_reasons.join(" · ")}</p>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {isDischarged && (
          // Same gate as the Residents page's Reactivate button.
          <Button
            type="button" size="sm" variant="default"
            disabled={!canReactivate}
            title={canReactivate ? undefined : "Resident Services or an administrator can reactivate this resident."}
            onClick={() => onReactivate(m.id)}
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1" />Reactivate instead
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" asChild>
          <Link to={matchLink(m)} target="_blank" rel="noreferrer">
            <ExternalLink className="w-3.5 h-3.5 mr-1" />
            {m.kind === "lead" ? "Open that lead" : "Open existing"}
          </Link>
        </Button>
      </div>
    </li>
  );
}

export default function DuplicatePersonStop({ check }) {
  const { actualFunctionalRole, actualUser } = useAuth();
  const canReactivate = canReactivateResident(actualFunctionalRole, actualUser?.role, actualUser);
  const { strong, weak, loading } = check;
  // "The same person returning" is only offered against an existing resident record; two open leads for one person is just a
  // duplicate lead, and the honest answer there is to open the other lead.
  const choices = OVERRIDE_KINDS.filter((c) => c.kind === OVERRIDE_DIFFERENT || returningOverrideApplies(strong));
  const chosen = choices.find((c) => c.kind === check.overrideKind) || null;

  if (!strong.length && !weak.length) {
    return loading
      ? <p className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" />Checking for existing records…</p>
      : null;
  }

  return (
    <div className="space-y-3" data-testid="duplicate-person-stop">
      {strong.length > 0 && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm">
          <p className="font-semibold text-red-800 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4" />
            This person may already be in the CRM — Save is locked
          </p>
          <ul className="mt-2 divide-y divide-red-200">
            {strong.map((m) => (
              <MatchRow key={`${m.kind}:${m.id}`} m={m} strong canReactivate={canReactivate} onReactivate={check.requestReactivate} />
            ))}
          </ul>
          <div className="mt-3 space-y-2 border-t border-red-200 pt-3">
            {/* Two acknowledgements, not one. A former resident coming back is not "a different person", and saying so to get
                past this panel puts a false statement in the record's Administrative note (TKT-01067). */}
            <p className="text-xs font-medium text-red-900">To continue, say which this is:</p>
            {choices.map((c) => (
              <label key={c.kind} className="flex items-start gap-2 text-sm text-red-900">
                <input
                  type="radio"
                  className="mt-1"
                  name="duplicate-override-kind"
                  checked={check.overrideKind === c.kind}
                  onChange={() => check.setOverrideKind(c.kind)}
                />
                <span>{c.label}</span>
              </label>
            ))}
            {chosen && (
              <div>
                <Label className="text-xs">Reason (required — saved on the new record)</Label>
                <Textarea
                  rows={2}
                  value={check.reason}
                  onChange={(e) => check.setReason(e.target.value)}
                  placeholder={chosen.placeholder}
                />
                {chosen.kind !== OVERRIDE_DIFFERENT && (
                  <p className="mt-1 text-[11px] text-red-800">
                    This records a new enquiry for someone already in the CRM. It does not reopen their resident record —
                    resident services do that when the placement is agreed.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {weak.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-amber-900 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4" />
            Similar records — please check (does not block Save)
          </p>
          <ul className="mt-2 divide-y divide-amber-200">
            {weak.map((m) => (
              <MatchRow key={`${m.kind}:${m.id}`} m={m} strong={false} canReactivate={canReactivate} onReactivate={check.requestReactivate} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Opens the reactivation wizard for the chosen discharged match. */
export function DuplicateReactivateHost({ check }) {
  const navigate = useNavigate();
  const id = check.reactivateId;
  const { data: resident = null } = useQuery({
    queryKey: ["resident", "duplicate-reactivate", id],
    queryFn: () => base44.entities.Resident.filter({ id }).then((r) => r[0] || null),
    enabled: !!id,
  });
  if (!id || !resident) return null;
  return (
    <ReactivateResidentDialog
      open
      onOpenChange={(v) => { if (!v) check.clearReactivate(); }}
      resident={resident}
      onReactivated={() => {
        check.clearReactivate();
        navigate(`/residents/${id}`);
      }}
    />
  );
}
