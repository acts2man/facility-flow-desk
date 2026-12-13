import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { ArrowRight, FileText, Download, Image } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { todayLA } from "@/lib/dateLA";
import {
  documentTypeLabel, documentsQueryKey, entityTypeLabel, listFacilityDocuments,
} from "@/lib/facilityDocumentsData";
import { ExpiryBadge } from "@/components/carehome/operations/FacilityDocuments";
import { fmtDate, fmtDateTime } from "@/components/carehome/operations/opsUi";
import StorageLink from "@/components/ui/StorageLink";
import SignedImage from "@/components/ui/SignedImage";

function DocumentRow({ url, fileName }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-border last:border-0 gap-3">
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <FileText className="w-4 h-4 text-orange-500 shrink-0" />
        <p className="text-sm font-medium truncate">{fileName}</p>
      </div>
      <StorageLink value={url} target="_blank" rel="noopener noreferrer" className="p-1.5 hover:bg-accent rounded transition-colors shrink-0">
        <Download className="w-4 h-4 text-muted-foreground" />
      </StorageLink>
    </div>
  );
}

/**
 * Read-only roll-up of facility_document for this home: how many of each type,
 * and the five most recent. Uploading happens in the Documents tab or at the
 * point of use (Insurance, Lease, Licenses …), never here — one upload path per
 * document is what keeps the same COI from being filed twice.
 */
function FacilityDocumentsSummary({ facilityId, onOpenDocuments }) {
  const today = todayLA();

  const { data: docs = [], isLoading } = useQuery({
    queryKey: documentsQueryKey(facilityId, ["summary"]),
    queryFn: () => listFacilityDocuments(facilityId),
    enabled: !!facilityId,
  });

  const byType = React.useMemo(() => {
    const counts = new Map();
    for (const d of docs) {
      const key = d.document_type || "";
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [docs]);

  // listFacilityDocuments already returns newest upload first.
  const recent = docs.slice(0, 5);

  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-sm">
          Facility Documents <span className="text-xs font-normal text-muted-foreground ml-1">({docs.length})</span>
        </CardTitle>
        {onOpenDocuments && (
          <Button size="sm" variant="outline" onClick={onOpenDocuments}>
            Open Documents tab <ArrowRight className="w-3.5 h-3.5 ml-1" />
          </Button>
        )}
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-4">
        {!facilityId ? (
          <p className="text-sm text-muted-foreground">
            This care home is not linked to a facility record yet, so its documents cannot be loaded.
          </p>
        ) : isLoading ? (
          <p className="text-sm text-muted-foreground">Loading documents…</p>
        ) : docs.length === 0 ? (
          <div className="text-center py-6">
            <FileText className="w-8 h-8 text-muted-foreground/30 mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">No documents on file for this home yet.</p>
            <p className="text-xs text-muted-foreground/80 mt-1">
              Upload them in the Documents tab, or on the record they belong to under Operations.
            </p>
            {onOpenDocuments && (
              <Button size="sm" className="mt-3" onClick={onOpenDocuments}>
                Go to Documents <ArrowRight className="w-3.5 h-3.5 ml-1" />
              </Button>
            )}
          </div>
        ) : (
          <>
            <div>
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80 mb-2">By document type</p>
              <div className="flex flex-wrap gap-1.5">
                {byType.map(([type, count]) => (
                  <span
                    key={type || "uncategorised"}
                    className="inline-flex items-center gap-1.5 text-xs border border-border rounded-full px-2.5 py-1 bg-muted/40"
                  >
                    {documentTypeLabel(type)}
                    <span className="font-semibold">{count}</span>
                  </span>
                ))}
              </div>
            </div>

            <div>
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80 mb-1">Most recent</p>
              <div className="divide-y divide-border">
                {recent.map(doc => (
                  <div key={doc.id} className="py-2 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium break-all">{doc.file_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {documentTypeLabel(doc.document_type)} · {entityTypeLabel(doc.entity_type)}
                        {doc.document_date ? ` · dated ${fmtDate(doc.document_date)}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {fmtDateTime(doc.uploaded_at)}
                        {doc.uploaded_by_email ? ` · ${doc.uploaded_by_email}` : ""}
                      </p>
                    </div>
                    <div className="shrink-0">
                      <ExpiryBadge expirationDate={doc.expiration_date} today={today} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function FacilityInformationTab({ careHome, facilityId, onOpenDocuments }) {
  const resolvedFacilityId = facilityId || careHome?.facility_id;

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
                <StorageLink key={photo.id} value={photo.file_url} target="_blank" rel="noopener noreferrer"
                  className="group relative overflow-hidden rounded-lg bg-muted aspect-square">
                  <SignedImage src={photo.file_url} alt={photo.file_name} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                    <span className="text-white text-xs font-medium">View</span>
                  </div>
                </StorageLink>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Documents — read-only summary; all uploading happens elsewhere. */}
      <FacilityDocumentsSummary facilityId={resolvedFacilityId} onOpenDocuments={onOpenDocuments} />

      {/* Files attached to compliance tasks are a different store entirely
          (ComplianceTask.attachments), so they stay listed here rather than
          quietly vanishing when the panel above moved to facility_document. */}
      {taskDocs.length > 0 && (
        <Card>
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm">
              Attached to compliance tasks
              <span className="text-xs font-normal text-muted-foreground ml-1">({taskDocs.length})</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-2">
            {taskDocs.map((doc, i) => <DocumentRow key={i} url={doc.url} fileName={doc.fileName} />)}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
