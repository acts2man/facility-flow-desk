import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { FileText, Download } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";

function FormRow({ form }) {
  return (
    <div className="flex items-center justify-between py-3 border-b border-border last:border-0 gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{form.task_type.replace("Form: ", "")}</p>
        <p className="text-xs text-muted-foreground">Added: {new Date(form.created_date).toLocaleDateString()}</p>
      </div>
      <div className="shrink-0 flex gap-2">
        {form.attachments?.length > 0 && form.attachments.map((att, i) => (
          <StorageLink
            key={i}
            value={att}
            target="_blank"
            rel="noopener noreferrer"
            className="p-2 hover:bg-accent rounded-md transition-colors"
            title="Download form"
          >
            <Download className="w-4 h-4 text-primary" />
          </StorageLink>
        ))}
      </div>
    </div>
  );
}

export default function BlankFormsTab({ careHome }) {
  const { data: forms = [], isLoading } = useQuery({
    queryKey: ["blank-forms", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter(
        { care_home_id: careHome.id },
        "-created_date",
        500
      ).then(t => t.filter(x => x.task_type?.startsWith("Form:"))),
    enabled: !!careHome?.id,
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3">
        <Card>
          <CardContent className="p-3 text-center">
            <p className="text-2xl font-bold text-slate-600">{forms.length}</p>
            <p className="text-xs text-muted-foreground">Total Forms Available</p>
          </CardContent>
        </Card>
      </div>

      {forms.length === 0 ? (
        <EmptyState icon={FileText} title="No blank forms" description="No blank forms are currently available." />
      ) : (
        <Card>
          <CardContent className="p-4">
            {forms.map(f => (
              <FormRow key={f.id} form={f} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}