import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { FileText, Download, Image } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import EmptyState from "@/components/EmptyState";

function DocumentRow({ url, fileName }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-border last:border-0 gap-3">
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <FileText className="w-4 h-4 text-orange-500 shrink-0" />
        <p className="text-sm font-medium truncate">{fileName}</p>
      </div>
      <a href={url} target="_blank" rel="noopener noreferrer" className="p-1.5 hover:bg-accent rounded transition-colors shrink-0">
        <Download className="w-4 h-4 text-muted-foreground" />
      </a>
    </div>
  );
}

export default function FacilityInformationTab({ careHome }) {
  const slug = careHome?.name
    ? careHome.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    : null;

  const { data: tasks = [], isLoading: tasksLoading } = useQuery({
    queryKey: ["facility-info-tasks", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter({ care_home_id: careHome.id }, "-created_date", 500)
        .then(all => all.filter(t => !t.task_type?.includes(":") || t.task_type?.startsWith("facility"))),
    enabled: !!careHome?.id,
  });

  const { data: careHomeFiles = [], isLoading: filesLoading } = useQuery({
    queryKey: ["facility-info-files", slug],
    queryFn: () => base44.entities.CareHomeFile.filter({ care_home_slug: slug, section_slug: "facility-information" }),
    enabled: !!slug,
  });

  const taskDocs = tasks.flatMap(t => (t.attachments || []).map(url => ({ url, fileName: url.split('/').pop().split('?')[0] || "Document" })));
  const images = careHomeFiles.filter(f => f.file_type?.startsWith("image/"));
  const fileDocs = careHomeFiles.filter(f => !f.file_type?.startsWith("image/"));
  const allDocs = [...taskDocs, ...fileDocs.map(f => ({ url: f.file_url, fileName: f.file_name }))];

  if (tasksLoading || filesLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <div className="space-y-5">
      {/* Images */}
      {images.length > 0 && (
        <Card>
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm flex items-center gap-2">
              <Image className="w-4 h-4 text-primary" />
              Facility Photos ({images.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {images.map(photo => (
                <a key={photo.id} href={photo.file_url} target="_blank" rel="noopener noreferrer"
                  className="group relative overflow-hidden rounded-lg bg-muted aspect-square">
                  <img src={photo.file_url} alt={photo.file_name} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                    <span className="text-white text-xs font-medium">View</span>
                  </div>
                </a>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Documents */}
      <Card>
        <CardHeader className="pb-2 pt-4 px-4">
          <CardTitle className="text-sm">Facility Documents <span className="text-xs font-normal text-muted-foreground ml-1">({allDocs.length})</span></CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-2">
          {allDocs.length === 0 ? (
            <EmptyState icon={FileText} title="No documents" description="No facility documents have been attached." />
          ) : (
            allDocs.map((doc, i) => <DocumentRow key={i} url={doc.url} fileName={doc.fileName} />)
          )}
        </CardContent>
      </Card>
    </div>
  );
}