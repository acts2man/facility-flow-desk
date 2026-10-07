import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, ExternalLink, FolderOpen } from "lucide-react";
import { format } from "date-fns";
import { base44 } from "@/api/base44Client";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";
import SensitiveDocLink from "@/components/security/SensitiveDocLink";
import PinLockedDocActions from "@/components/security/PinLockedDocActions";
import { isPinLockedDocType } from "@/lib/pinLockedDocTypes";

// Resident detail Documents tab — mobile.
// The desktop ResidentDocumentsTab queries three entities:
//   - CareHomeFile (legacy)
//   - ResidentDocument (newer)
//   - CommunicationAttachment (email attachments)
// We mirror the same three queries and render a single unified list, sorted
// by date desc. Uploading documents on mobile is deferred (it requires the
// shared MobileBottomSheet + file picker UX in Phase 7) — for now, the tab
// is read-only with an inline note.

function normalize(doc, source) {
  const documentType = source === "resident-document" ? doc.document_type : undefined;
  // PIN-locked rows (ach_cc_form) show type + date only; never a file name.
  const locked = isPinLockedDocType(documentType);
  return {
    locked,
    id: `${source}-${doc.id}`,
    rawId: doc.id,
    // Only resident-document rows carry a document_type; CareHomeFile and
    // email attachments have none, so they stay undefined and SensitiveDocLink
    // renders them as a plain anchor exactly as before.
    documentType,
    name: locked ? "ACH / Credit Card Form" : (doc.file_name || doc.name || doc.title || "Document"),
    url: doc.public_url || doc.file_url || doc.url || null,
    createdAt: doc.created_date || doc.uploaded_at || doc.created_at || null,
    category: doc.category || doc.document_type || source,
    source,
  };
}

export default function DocumentsTab({ resident }) {
  const residentId = resident?.id;

  const { data: careHomeFiles = [], isLoading: l1 } = useQuery({
    queryKey: ["resident-documents", residentId],
    queryFn: () => base44.entities.CareHomeFile.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });
  const { data: residentDocs = [], isLoading: l2 } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });
  const { data: emailAttachments = [], isLoading: l3 } = useQuery({
    queryKey: ["resident-email-attachments", residentId],
    queryFn: () => base44.entities.CommunicationAttachment.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });

  const isLoading = l1 || l2 || l3;

  const docs = useMemo(() => {
    const all = [
      ...careHomeFiles.map(d => normalize(d, "care-home-file")),
      ...residentDocs.map(d => normalize(d, "resident-document")),
      ...emailAttachments.map(d => normalize(d, "email-attachment")),
    ];
    return all.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  }, [careHomeFiles, residentDocs, emailAttachments]);

  if (isLoading) {
    return <MobileListSkeleton rows={4} height="h-14" />;
  }

  return (
    <div className="space-y-3">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">
        {docs.length} document{docs.length === 1 ? "" : "s"}
      </p>

      {docs.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            icon={FolderOpen}
            title="No documents on file"
            subtitle="Documents uploaded via desktop will appear here."
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {docs.map(doc => (
            <li key={doc.id} className="bg-card border border-border rounded-xl p-3">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-md bg-primary/10 text-primary shrink-0">
                  <FileText className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{doc.name}</p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {doc.createdAt ? format(new Date(doc.createdAt), "MMM d, yyyy") : "—"}
                    {doc.category ? ` · ${doc.category}` : ""}
                  </p>
                </div>
                {doc.locked ? (
                  <PinLockedDocActions
                    documentId={doc.rawId}
                    viewClassName="h-11 w-11 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
                  />
                ) : doc.url ? (
                  <SensitiveDocLink
                    documentType={doc.documentType}
                    documentId={doc.rawId}
                    residentId={residentId}
                    fileUrl={doc.url}
                    title={`Open ${doc.name}`}
                    className="h-11 w-11 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </SensitiveDocLink>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <p className="text-[11px] text-muted-foreground px-1">
        Uploading from mobile is coming in a later phase. Use the desktop document uploader for now.
      </p>
    </div>
  );
}
