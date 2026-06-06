import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, Circle } from "lucide-react";
import { format } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import { WRAP_PACKET_DOCS } from "@/lib/wrapPacket";

// DOCS uses { key, label } where key === canonical document_type. Persisted on
// WrapPacket as ${key}_completed / ${key}_completed_at.
// NOTE: leadId here is treated as a resident_id by upstream callers — wrap
// packet does not gate on payer here (assessment phase doesn't have a resolved
// primary alias yet). Mirror the canonical 5-doc set from src/lib/wrapPacket.js.
// TODO: when an active BillingProfile is reliably available at the assessment
// stage, gate this with isMCWrapPacketResident.
const DOCS = WRAP_PACKET_DOCS.map(d => ({ key: d.type, label: d.label }));

export default function WrapPacketChecklist({ leadId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: packets = [] } = useQuery({
    queryKey: ["wrap-packet", leadId],
    queryFn: () => base44.entities.WrapPacket.filter({ resident_id: leadId }),
    enabled: !!leadId,
  });

  const packet = packets[0];

  const createMutation = useMutation({
    mutationFn: (data) => packet
      ? base44.entities.WrapPacket.update(packet.id, data)
      : base44.entities.WrapPacket.create({ resident_id: leadId, ...data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wrap-packet", leadId] }),
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const toggleDoc = (key, currentVal) => {
    const updates = {
      [`${key}_completed`]: !currentVal,
      [`${key}_completed_at`]: !currentVal ? new Date().toISOString() : null,
    };
    createMutation.mutate(updates);
  };

  const completedCount = DOCS.filter(d => packet?.[`${d.key}_completed`]).length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-medium">Wrap Packet</CardTitle>
          <Badge className={completedCount === DOCS.length ? "bg-emerald-100 text-emerald-700 border-0" : "bg-slate-100 text-slate-600 border-0"}>
            {completedCount}/{DOCS.length} complete
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {DOCS.map(doc => {
          const completed = !!packet?.[`${doc.key}_completed`];
          const completedAt = packet?.[`${doc.key}_completed_at`];
          return (
            <div key={doc.key} className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Checkbox
                  id={doc.key}
                  checked={completed}
                  onCheckedChange={() => toggleDoc(doc.key, completed)}
                />
                <label htmlFor={doc.key} className={`text-sm cursor-pointer ${completed ? "line-through text-muted-foreground" : "text-foreground"}`}>
                  {doc.label}
                </label>
              </div>
              {completedAt && (
                <span className="text-xs text-muted-foreground shrink-0">
                  {format(new Date(completedAt), "MM/dd/yy")}
                </span>
              )}
              {!completed ? <Circle className="w-4 h-4 text-muted-foreground shrink-0" /> : <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}