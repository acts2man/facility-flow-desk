import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Circle } from "lucide-react";
import { WRAP_PACKET_DOCS, isMCWrapPacketResident } from "@/lib/wrapPacket";

export default function WrapPacketSection({ residentId }) {
  const { data: documents = [] } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Resolve the resident's primary payer alias so we can gate to MasterCare only.
  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId, status: "active" }),
    enabled: !!residentId,
  });
  const primaryProfile =
    profiles.find(p => p.is_primary && p.status === "active") ||
    profiles.find(p => p.status === "active") ||
    null;
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const primaryAlias = primaryProfile?.payer_alias_id
    ? payerAliases.find(a => a.id === primaryProfile.payer_alias_id)
    : null;

  // MasterCare-only gate (Recup OR Long-Term). Other payers don't need a wrap packet.
  if (!isMCWrapPacketResident(primaryAlias)) return null;

  const presentTypes = new Set(documents.map(d => d.document_type));
  // Only the required documents count toward "Complete" (owner decision 2026-12-15).
  const completed = WRAP_PACKET_DOCS.filter(d => d.required && presentTypes.has(d.type)).length;
  const total = WRAP_PACKET_DOCS.filter(d => d.required).length;
  const isComplete = completed === total;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">Wrap Packet</CardTitle>
          <span className={`text-xs font-semibold px-3 py-1 rounded-full ${isComplete ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
            {isComplete ? "Complete" : `Incomplete — ${completed}/${total}`}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-2">
          {WRAP_PACKET_DOCS.map(doc => {
            const present = presentTypes.has(doc.type);
            const file = documents.find(d => d.document_type === doc.type);
            return (
              <div key={doc.type} className="flex items-center gap-3 py-1.5 border-b last:border-0">
                {present
                  ? <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />
                  : <Circle className="w-4 h-4 text-muted-foreground/40 shrink-0" />
                }
                <span className={`text-sm ${present ? "text-foreground font-medium" : "text-muted-foreground"}`}>
                  {doc.label}{!doc.required && <span className="ml-1 text-xs text-muted-foreground">(optional)</span>}
                </span>
                {present && file && (
                  <span className="ml-auto text-xs text-muted-foreground truncate max-w-[140px]">{file.document_name}</span>
                )}
                {!present && (
                  <span className="ml-auto text-xs text-muted-foreground/60">{doc.required ? "Missing" : "Not uploaded"}</span>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-3 h-1.5 bg-muted rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${isComplete ? "bg-green-500" : "bg-amber-400"}`}
            style={{ width: `${(completed / total) * 100}%` }}
          />
        </div>
        <p className="text-xs text-muted-foreground mt-1.5">{completed} of {total} required documents on file</p>
      </CardContent>
    </Card>
  );
}
