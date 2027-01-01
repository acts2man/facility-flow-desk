/**
 * Care home → Documents. Every document on the facility, whatever tab filed it.
 *
 * This used to read `care_home_file`, a table with zero rows left over from the
 * Base44 migration. It now reads `facility_document` filtered by facility_id
 * only — the same table the per-record <FacilityDocuments> panels write to — so
 * a COI uploaded on the Insurance tab and a licence scan uploaded on Licenses
 * both show up here without being uploaded twice. (care_home_file is untouched;
 * it is simply no longer read.)
 *
 * "Source tab" is the entity_type rendered as the tab that owns it, and it
 * links back to that tab with the record expanded.
 *
 * Upload here writes entity_type='general' / entity_id=NULL: a facility
 * document that is not tied to any one record. Rows are archived rather than
 * deleted from this screen — deletion belongs at the point of use, where the
 * person doing it can see what the document is attached to.
 */

import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive, ArchiveRestore, Expand, FileText, Search, Upload,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { todayLA } from "@/lib/dateLA";
import { useAuth } from "@/lib/AuthContext";
import { canViewOperationsTab } from "@/lib/permissions";
import {
  DOCUMENT_TYPES, EXPIRING_SOON_DAYS, documentExpiryStatus, documentTypeLabel,
  documentsQueryKey, entityTypeLabel, entityTypeOptions, formatFileSize,
  listFacilityDocuments, operationsTabForEntityType, setDocumentArchived,
} from "@/lib/facilityDocumentsData";
import FacilityDocumentPreview from "@/components/carehome/operations/FacilityDocumentPreview";
import {
  ExpiryBadge, FacilityDocumentUploadDialog,
} from "@/components/carehome/operations/FacilityDocuments";
import {
  EmptyState, ErrorState, ListSkeleton, ToneBadge, fmtDate, fmtDateTime,
} from "@/components/carehome/operations/opsUi";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const ALL = "__all__";

export default function CareHomeDocumentsTab({ careHome, facilityId, onOpenRecord }) {
  const who = usePersonLabel();
  const resolvedFacilityId = facilityId || careHome?.facility_id;
  const qc = useQueryClient();
  const { toast } = useToast();
  const { functionalRole } = useAuth();
  const today = todayLA();

  const [search, setSearch] = useState("");
  const [documentType, setDocumentType] = useState(ALL);
  const [entityType, setEntityType] = useState(ALL);
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [previewing, setPreviewing] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const queryKey = documentsQueryKey(resolvedFacilityId, ["all", includeArchived]);
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listFacilityDocuments(resolvedFacilityId, { includeArchived }),
    enabled: !!resolvedFacilityId,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: documentsQueryKey(resolvedFacilityId) });

  const archiveMutation = useMutation({
    mutationFn: ({ id, archived }) => setDocumentArchived(id, archived),
    onSuccess: (_d, vars) => {
      invalidate();
      toast({ title: vars.archived ? "Document archived" : "Document restored" });
    },
    onError: (err) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(row => {
      if (documentType !== ALL && row.document_type !== documentType) return false;
      if (entityType !== ALL && row.entity_type !== entityType) return false;
      if (expiringOnly) {
        const status = documentExpiryStatus(row.expiration_date, today);
        if (!status || status.status === "ok") return false;
      }
      if (!q) return true;
      return [row.file_name, row.title, row.notes]
        .some(v => String(v || "").toLowerCase().includes(q));
    });
  }, [rows, search, documentType, entityType, expiringOnly, today]);

  // Only offer document types that actually appear on this facility, plus
  // whatever is currently selected so the filter never selects itself away.
  const typeOptions = useMemo(() => {
    const present = new Set(rows.map(r => r.document_type).filter(Boolean));
    return DOCUMENT_TYPES.filter(t => present.has(t) || t === documentType);
  }, [rows, documentType]);

  const expiringCount = rows.filter(r => {
    const status = documentExpiryStatus(r.expiration_date, today);
    return status && status.status !== "ok";
  }).length;

  if (!resolvedFacilityId) {
    return (
      <div className="text-center py-16">
        <p className="text-sm text-muted-foreground">
          This care home is not linked to a facility record yet, so its documents cannot be loaded.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-base font-semibold text-foreground">Documents</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Every document filed against this home, from any tab. Upload here for documents
            that belong to the home rather than to one record.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {expiringCount > 0 && (
            <ToneBadge tone="amber">{expiringCount} expiring or expired</ToneBadge>
          )}
          <Button size="sm" onClick={() => setUploadOpen(true)}>
            <Upload className="w-3.5 h-3.5 mr-1" /> Upload
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search file name, title or notes…"
            className="pl-9"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>

        <Select value={documentType} onValueChange={setDocumentType}>
          <SelectTrigger className="w-[190px]"><SelectValue placeholder="All document types" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All document types</SelectItem>
            {typeOptions.map(t => (
              <SelectItem key={t} value={t}>{documentTypeLabel(t)}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={entityType} onValueChange={setEntityType}>
          <SelectTrigger className="w-[170px]"><SelectValue placeholder="All source tabs" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All source tabs</SelectItem>
            {entityTypeOptions().map(o => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          size="sm"
          variant={expiringOnly ? "secondary" : "outline"}
          onClick={() => setExpiringOnly(v => !v)}
        >
          Expiring within {EXPIRING_SOON_DAYS} days
        </Button>

        <Button
          size="sm"
          variant={includeArchived ? "secondary" : "outline"}
          onClick={() => setIncludeArchived(v => !v)}
        >
          {includeArchived ? "Hide archived" : "Show archived"}
        </Button>
      </div>

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="documents" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No documents on file"
          description="Upload leases, licences, certificates and anything else this home needs on hand."
          actionLabel="Upload a document"
          onAction={() => setUploadOpen(true)}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No documents match these filters"
          description="Clear the search or filters to see the rest."
        />
      ) : (
        <div className="border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border bg-muted/40">
                <th className="px-3 py-2 font-medium">File</th>
                <th className="px-3 py-2 font-medium">Document type</th>
                <th className="px-3 py-2 font-medium">Source tab</th>
                <th className="px-3 py-2 font-medium">Document date</th>
                <th className="px-3 py-2 font-medium">Expiration</th>
                <th className="px-3 py-2 font-medium">Uploaded by</th>
                <th className="px-3 py-2 font-medium">Uploaded at</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(row => {
                const expiry = documentExpiryStatus(row.expiration_date, today);
                const rowTone = row.is_archived
                  ? "opacity-60"
                  : expiry?.status === "expired"
                    ? "bg-red-50 dark:bg-red-950/20"
                    : expiry?.status === "expiring" ? "bg-amber-50 dark:bg-amber-950/20" : "";
                // No link into an Operations sub-tab this seat cannot see
                // (Licenses / Licensing are by role); the label still shows.
                const targetTab = operationsTabForEntityType(row.entity_type);
                const linkable = targetTab && canViewOperationsTab(targetTab, functionalRole);

                return (
                  <tr key={row.id} className={`border-b border-border last:border-0 hover:bg-muted/30 ${rowTone}`}>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className="font-medium text-left hover:text-primary hover:underline break-all"
                        onClick={() => setPreviewing(row)}
                      >
                        {row.file_name}
                      </button>
                      {row.title && <div className="text-xs text-muted-foreground">{row.title}</div>}
                      <div className="text-xs text-muted-foreground">
                        {formatFileSize(row.file_size_bytes)}
                        {row.is_archived && <span className="ml-2 uppercase tracking-wide">Archived</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2">{documentTypeLabel(row.document_type)}</td>
                    <td className="px-3 py-2">
                      {linkable && row.entity_id && onOpenRecord ? (
                        <button
                          type="button"
                          className="text-blue-600 hover:underline"
                          onClick={() => onOpenRecord(row.entity_type, row.entity_id)}
                        >
                          {entityTypeLabel(row.entity_type)}
                        </button>
                      ) : (
                        <span className="text-muted-foreground">{entityTypeLabel(row.entity_type)}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtDate(row.document_date)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {row.expiration_date ? (
                        <div className="flex flex-col gap-1">
                          <span>{fmtDate(row.expiration_date)}</span>
                          <ExpiryBadge expirationDate={row.expiration_date} today={today} />
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 break-all">{who(row.uploaded_by_email) || "—"}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtDateTime(row.uploaded_at)}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <Button variant="ghost" size="icon" className="h-7 w-7" title="Expand"
                              onClick={() => setPreviewing(row)}>
                        <Expand className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title={row.is_archived ? "Restore" : "Archive"}
                        disabled={archiveMutation.isPending}
                        onClick={() => archiveMutation.mutate({ id: row.id, archived: !row.is_archived })}
                      >
                        {row.is_archived
                          ? <ArchiveRestore className="w-3.5 h-3.5" />
                          : <Archive className="w-3.5 h-3.5" />}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <FacilityDocumentUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        facilityId={resolvedFacilityId}
        entityType="general"
        entityId={null}
        heading="Upload facility documents"
        onUploaded={invalidate}
      />

      <FacilityDocumentPreview doc={previewing} onClose={() => setPreviewing(null)} />
    </div>
  );
}
