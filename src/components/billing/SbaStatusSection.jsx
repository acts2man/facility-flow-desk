import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { FileCheck2, FileWarning, ExternalLink, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { laDateOf } from "@/lib/dateLA";
import { isMCWrapPacketResident } from "@/lib/wrapPacket";
import SensitiveDocLink from "@/components/security/SensitiveDocLink";
import RevisedSbaResolveDialog from "@/components/alerts/RevisedSbaResolveDialog";
import {
  lastMoveInDate,
  formatSbaDate,
  revisedSbaStatus,
  REVISED_SBA_ALERT_TYPE,
} from "@/lib/revisedSba";

/**
 * SbaStatusSection — read-only SBA status on the resident's Billing tab.
 *
 * WHY THERE IS NO DATE EDITOR HERE ANY MORE
 * A revised SBA carries the SAME authorization date as the original — only the
 * facility changes — so `sba_received_at` can never prove a revised SBA exists,
 * and letting staff re-date it was a gate that could be satisfied without the
 * document. `sba_received_at` is still shown as the ORIGINAL authorization
 * date, but it is not editable from here and it gates nothing.
 *
 * What actually closes the "Revised SBA needed after transfer" alert is
 * `resident.sba_revised_for_move_in` — the move_in_date the on-file revised SBA
 * covers — which is written only by RevisedSbaResolveDialog, against a real
 * `sba` ResidentDocument. This section mirrors sync_revised_sba_alerts()'s own
 * comparison so the line staff read matches what the nightly job will do.
 *
 * Self-gates to MasterCare residents — the same gate WrapPacketSection uses —
 * because an SBA is a MasterCare artifact and this is noise on a Private Pay
 * record. Shows nothing about revisions for a resident who has never
 * transferred.
 *
 * SBAs do NOT expire; there is deliberately no expiration field here.
 *
 * Props: resident, primaryAlias, onResidentUpdated.
 */
export default function SbaStatusSection({ resident, primaryAlias, onResidentUpdated }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [resolveOpen, setResolveOpen] = useState(false);

  const residentId = resident?.id || null;
  const isMC = isMCWrapPacketResident(primaryAlias);

  // The alert function keys off MAX(move_in_date); read the same rows.
  const { data: moves = [] } = useQuery({
    queryKey: ["move-history", residentId],
    queryFn: () => base44.entities.MoveHistory.filter({ resident_id: residentId }),
    enabled: !!residentId && isMC,
  });

  // Same cache key the Documents tab uses, so the dialog's upload lands here too.
  const { data: docs = [] } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId && isMC,
  });

  // The open alert, when the nightly job has already raised one — so resolving
  // from here stamps the real row rather than leaving it open behind a fixed
  // resident record. Absent is fine: the dialog treats a null id as "nothing to
  // stamp" and the function's auto-resolve branch closes it on the next run.
  const { data: openAlerts = [] } = useQuery({
    queryKey: ["revised-sba-alert", residentId],
    queryFn: () => base44.entities.SystemAlert.filter({
      resident_id: residentId,
      alert_type: REVISED_SBA_ALERT_TYPE,
      resolved_at: null,
    }),
    enabled: !!residentId && isMC,
  });

  const lastMoveIn = useMemo(() => lastMoveInDate(moves), [moves]);
  const waivedDate = resident?.sba_transfer_waived_at ? laDateOf(resident.sba_transfer_waived_at) : null;
  const status = revisedSbaStatus(resident, lastMoveIn, waivedDate);

  if (!isMC) return null;

  // `sba_received_at` is a timestamptz holding the ORIGINAL authorization date;
  // laDateOf() reduces it to the Pacific calendar day, which is how it has
  // always been displayed.
  const authorizationDate = resident?.sba_received_at ? laDateOf(resident.sba_received_at) : null;

  const linkedDoc = resident?.sba_revised_document_id
    ? docs.find(d => d.id === resident.sba_revised_document_id) || null
    : null;

  const alertRow = openAlerts[0] || { id: null, resident_id: residentId, facility_id: null };

  return (
    <div className="bg-card border rounded-lg p-3 space-y-2">
      <div>
        <p className="text-xs text-muted-foreground flex items-center gap-1.5 mb-1">
          <FileCheck2 className="w-3.5 h-3.5" /> SBA authorization date
        </p>
        <p className="font-semibold text-sm">
          {authorizationDate ? formatSbaDate(authorizationDate) : "—"}
        </p>
      </div>

      {/* A resident who has never transferred has nothing to revise. */}
      {status !== "not_transferred" && (
        <div className="border-t pt-2">
          {status === "on_file" && (
            <div className="flex items-start gap-1.5">
              <FileCheck2 className="w-3.5 h-3.5 mt-0.5 shrink-0 text-emerald-600" />
              <div className="min-w-0 text-xs">
                {/* A div, not a <p>: SensitiveDocLink renders a button + Dialog
                    for sensitive types, which cannot legally nest in a <p> if
                    'sba' is ever added to SENSITIVE_DOC_TYPES. */}
                <div className="text-foreground">
                  Revised SBA on file for the {formatSbaDate(resident.sba_revised_for_move_in)} transfer
                  {linkedDoc ? " — " : ""}
                  {linkedDoc && (
                    <SensitiveDocLink
                      documentType={linkedDoc.document_type}
                      documentId={linkedDoc.id}
                      residentId={residentId}
                      fileUrl={linkedDoc.file_url}
                      title="Open the revised SBA"
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    >
                      {linkedDoc.document_name || "Revised SBA"}
                      <ExternalLink className="w-3 h-3" />
                    </SensitiveDocLink>
                  )}
                </div>
                <p className="text-muted-foreground mt-0.5">
                  Recorded by {resident.sba_revised_by || "—"}
                  {resident.sba_revised_at
                    ? ` on ${formatSbaDate(laDateOf(resident.sba_revised_at))}`
                    : ""}
                </p>
              </div>
            </div>
          )}

          {status === "waived" && (
            <div className="flex items-start gap-1.5">
              <FileCheck2 className="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 text-xs">
                <p className="text-foreground">
                  No revised SBA needed for the {formatSbaDate(lastMoveIn)} transfer
                  {resident.sba_transfer_waived_note ? ` — ${resident.sba_transfer_waived_note}` : ""}
                </p>
                <p className="text-muted-foreground mt-0.5">
                  Waived by {resident.sba_transfer_waived_by || "—"}
                  {waivedDate ? ` on ${formatSbaDate(waivedDate)}` : ""}
                </p>
              </div>
            </div>
          )}

          {status === "needed" && (
            <div className="flex items-start justify-between gap-3">
              <p className="flex items-start gap-1.5 text-xs text-amber-700">
                <FileWarning className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" />
                <span>Revised SBA needed for the {formatSbaDate(lastMoveIn)} transfer</span>
              </p>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs shrink-0"
                onClick={() => setResolveOpen(true)}
              >
                <Upload className="w-3 h-3 mr-1" />Upload revised SBA
              </Button>
            </div>
          )}
        </div>
      )}

      <RevisedSbaResolveDialog
        open={resolveOpen}
        onOpenChange={setResolveOpen}
        alert={alertRow}
        resident={resident}
        userEmail={user?.email}
        onResolved={() => {
          qc.invalidateQueries({ queryKey: ["residents"] });
          qc.invalidateQueries({ queryKey: ["revised-sba-alert", residentId] });
          qc.invalidateQueries({ queryKey: ["resident-billing-alerts", residentId] });
          qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
          qc.invalidateQueries({ queryKey: ["system-alerts"] });
          onResidentUpdated?.();
        }}
      />
    </div>
  );
}
