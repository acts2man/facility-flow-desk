import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { UserCheck, FileText } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";
function AssociationRow({ record }) {
  return (
    <div className="flex items-start justify-between py-3 border-b border-border last:border-0 gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{record.task_type.replace("Staff Association: ", "")}</p>
        <p className="text-xs text-muted-foreground">Created: {new Date(record.created_date).toLocaleDateString()}</p>
        {record.attachments?.length > 0 && (
          <div className="flex gap-1 mt-2 flex-wrap">
            {record.attachments.map((att, i) => (
              <StorageLink key={i} value={att} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline flex items-center gap-1">
                <FileText className="w-3 h-3" /> Doc
              </StorageLink>
            ))}
          </div>
        )}
      </div>
      <div className="shrink-0">
        <Badge variant="outline" className="text-xs">Confirmed</Badge>
      </div>
    </div>
  );
}

export default function StaffAssociationTab({ careHome }) {
  const { data: records = [], isLoading } = useQuery({
    queryKey: ["staff-association", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter(
        { care_home_id: careHome.id },
        "-created_date",
        500
      ).then(t => t.filter(x => x.task_type?.startsWith("Staff Association:"))),
    enabled: !!careHome?.id,
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3">
        <Card>
          <CardContent className="p-3 text-center">
            <p className="text-2xl font-bold text-green-600">{records.length}</p>
            <p className="text-xs text-muted-foreground">Total Confirmations</p>
          </CardContent>
        </Card>
      </div>

      {records.length === 0 ? (
        <EmptyState icon={UserCheck} title="No staff associations" description="No staff association confirmations have been recorded." />
      ) : (
        <Card>
          <CardContent className="p-4">
            {records.map(r => (
              <AssociationRow key={r.id} record={r} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}