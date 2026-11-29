import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { FileText, Image, ExternalLink, AlertCircle, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";

function FileRow({ file }) {
  const isImage = file.file_type?.startsWith("image/");
  return (
    <StorageLink
      value={file.file_url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-3 p-2 rounded-md hover:bg-accent group transition-colors"
    >
      {isImage
        ? <Image className="w-4 h-4 text-blue-500 shrink-0" />
        : <FileText className="w-4 h-4 text-red-500 shrink-0" />}
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground truncate group-hover:text-primary">{file.file_name}</p>
        {file.card_title_or_source_group && (
          <p className="text-xs text-muted-foreground truncate">{file.card_title_or_source_group}</p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {file.review_status === "needs-review"
          ? <AlertCircle className="w-3.5 h-3.5 text-amber-500" title="Needs Review" />
          : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" title="Classified" />}
        <ExternalLink className="w-3.5 h-3.5 text-muted-foreground opacity-0 group-hover:opacity-100" />
      </div>
    </StorageLink>
  );
}

export default function ResidentDocumentsSection({ residentId }) {
  const { data: files = [], isLoading } = useQuery({
    queryKey: ["resident-care-home-files", residentId],
    queryFn: () => base44.entities.CareHomeFile.filter({
      primary_entity_type: "resident",
      primary_entity_id: residentId,
    }),
    enabled: !!residentId,
  });

  if (isLoading) {
    return <div className="flex justify-center py-6"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  // Group by category
  const groups = {};
  files.forEach(f => {
    const key = f.card_title_or_source_group || "Documents";
    if (!groups[key]) groups[key] = [];
    groups[key].push(f);
  });

  return (
    <Card>
      <CardHeader className="pb-2 pt-3 px-4">
        <CardTitle className="text-sm flex items-center gap-2">
          <FileText className="w-4 h-4 text-primary" />
          Migrated Documents
          <Badge variant="outline" className="text-xs ml-1">{files.length}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4 pt-0">
        {files.length === 0 ? (
          <EmptyState icon={FileText} title="No migrated documents" description="Documents matched to this resident will appear here." />
        ) : (
          <div className="space-y-3">
            {Object.entries(groups).map(([groupName, groupFiles]) => (
              <div key={groupName}>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">{groupName}</p>
                <div className="space-y-0.5">
                  {groupFiles.map(f => <FileRow key={f.id} file={f} />)}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}