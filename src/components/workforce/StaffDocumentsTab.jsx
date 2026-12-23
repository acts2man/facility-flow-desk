import React, { useState, useRef, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { supabase } from "@/lib/supabaseClient";
import { FileText, Image, ExternalLink, Upload, Trash2, Loader2, AlertCircle, CheckCircle2, Clock, Lock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import EmptyState from "@/components/EmptyState";
import { format, parseISO } from "date-fns";
import { listStaffSensitiveDocs } from "@/lib/pinLockedDocsApi";
import { staffLockedDocType } from "@/lib/staffSensitiveDocTypes";
import { StaffLockedUpload, StaffLockedList } from "@/components/workforce/StaffLockedDocs";
import StorageLink from "@/components/ui/StorageLink";

const DOC_CATEGORIES = [
  "Time Cards",
  "CPR/First Aid",
  "Health Screening (LIC503)",
  "LIC501",
  "LIC508D",
  "LIC308",
  "LIC9163",
  "Fingerprints",
  "SOC341",
  "Association",
  "Admin Cert",
  "Background Check",
  "ID / Passport",
  "Training Certificate",
  "Corrective Action",
  "W-9",
  "ACH Info",
  "Social Security Card",
  "Passport",
  "Photo ID",
  "Other",
];

// Display names where the tab label differs from the stored value. Files are
// tagged with the stored name (card_title_or_source_group), so LIC508D must
// stay as-is or existing files would vanish from the tab.
// "ID / Passport" holds older, unlocked files; new ID scans go on the locked
// Passport / Photo ID tabs.
const TAB_LABELS = { LIC508D: "LIC508 / 508D", "ID / Passport": "ID / Passport (old, unlocked)" };

// Tabs that show the "Renewal Date" box (care_home_file.expiration_date). Only
// CPR/First Aid today; the column is generic, so another tab can be added here.
// Reminders off this date are a separate change (PR 2).
const RENEWAL_DATE_TABS = new Set(["CPR/First Aid"]);

// Renewal date on one existing file row. Saves on blur, not on change: typing a
// year into a date input fires a change per digit ("0002", "0020", ...), and
// each would otherwise be written. Clearing the box saves NULL.
function RenewalDateInput({ file, onSaved }) {
  const saved = file.expiration_date || "";
  const [value, setValue] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  // Follow the stored value when the row refetches (e.g. after a save).
  useEffect(() => { setValue(saved); }, [saved]);

  async function save() {
    if (value === saved) return;
    setSaving(true);
    setError(null);
    try {
      await base44.entities.CareHomeFile.update(file.id, { expiration_date: value || null });
      await onSaved();
    } catch (err) {
      setError(err?.message || "Save failed");
      setValue(saved);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex items-center gap-1 shrink-0">
      <Label htmlFor={`renewal-${file.id}`} className="text-[10px] text-muted-foreground whitespace-nowrap">
        Renewal Date
      </Label>
      <Input
        id={`renewal-${file.id}`}
        type="date"
        value={value}
        disabled={saving}
        onChange={e => setValue(e.target.value)}
        onBlur={save}
        className="h-6 text-[11px] w-32 px-1.5"
      />
      {saving && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
      {error && <span className="text-[10px] text-destructive" title={error}>Not saved</span>}
    </div>
  );
}

function FileIcon({ fileType }) {
  if (fileType?.startsWith("image/")) return <Image className="w-4 h-4 text-blue-500 shrink-0" />;
  return <FileText className="w-4 h-4 text-red-500 shrink-0" />;
}

export default function StaffDocumentsTab({ staffId, staffName, careHomeSlug }) {
  const qc = useQueryClient();
  const fileInputRef = useRef();
  const [uploading, setUploading] = useState(false);
  const [activeTab, setActiveTab] = useState("Time Cards");
  // Time card date — defaults to today
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  const todayStr = new Date().toISOString().split("T")[0];
  const [timecardDate, setTimecardDate] = useState(todayStr);
  // Renewal date for the next upload on a RENEWAL_DATE_TABS tab. Optional.
  const [renewalDate, setRenewalDate] = useState("");

  // Is care_home_file.expiration_date there yet? The frontend can go live
  // before the migration that adds it (CLAUDE.md §11), so the Renewal Date box
  // stays hidden until a probe select on the column succeeds.
  const { data: hasRenewalColumn = false } = useQuery({
    queryKey: ["care-home-file-has-expiration-date"],
    queryFn: async () => {
      const { error } = await supabase.from("care_home_file").select("expiration_date").limit(1);
      return !error;
    },
    staleTime: Infinity,
  });
  const showRenewal = hasRenewalColumn && RENEWAL_DATE_TABS.has(activeTab);

  const { data: uploadedFiles = [], isLoading: loadingUploaded } = useQuery({
    queryKey: ["staff-documents", staffId],
    queryFn: () => base44.entities.CareHomeFile.filter({ primary_entity_type: "staff", primary_entity_id: staffId }),
    enabled: !!staffId,
  });

  const { data: migratedFiles = [], isLoading: loadingMigrated } = useQuery({
    queryKey: ["staff-migrated-files", staffName],
    queryFn: () => base44.entities.CareHomeFile.filter({ primary_entity_type: "staff", primary_entity_name: staffName }),
    enabled: !!staffName,
  });

  const uploadedIds = new Set(uploadedFiles.map(f => f.id));
  const files = [
    ...uploadedFiles,
    ...migratedFiles.filter(f => !uploadedIds.has(f.id) && !f.primary_entity_id),
  ];
  const isLoading = loadingUploaded || loadingMigrated;

  // W-9 / ACH Info tabs: PIN-locked files in a private bucket (staffSensitiveDocTypes.js).
  // The list carries no file names or links. A failed call (schema or function not
  // live yet) shows "Not available yet" on those two tabs and nothing else changes.
  const { data: lockedRes, error: lockedErr, refetch: refetchLocked } = useQuery({
    queryKey: ["staff-sensitive-docs", staffId],
    queryFn: () => listStaffSensitiveDocs(staffId),
    enabled: !!staffId,
    retry: false,
  });
  const lockedType = staffLockedDocType(activeTab);
  // `doc_types` = the locked tabs this caller may use (a Team Lead gets only "w9"; the
  // allow-list seats get both). Absent before migration 20261211130500: then every tab.
  const lockedTypesAllowed = Array.isArray(lockedRes?.doc_types) ? lockedRes.doc_types : null;
  const lockedStatus = lockedErr ? "unavailable"
    : lockedRes?.error === "not_authorized" ? "no_access"
    : lockedRes?.success
      ? (lockedType && lockedTypesAllowed && !lockedTypesAllowed.includes(lockedType) ? "no_access" : "ok")
      : "unavailable";
  const lockedDocs = lockedRes?.success ? (lockedRes.docs || []) : [];
  const lockedForTab = lockedDocs.filter(d => d.doc_type === lockedType);

  const [deletingIds, setDeletingIds] = useState(new Set());

  async function refreshFiles() {
    await qc.invalidateQueries({ queryKey: ["staff-documents", staffId] });
    await qc.invalidateQueries({ queryKey: ["staff-migrated-files", staffName] });
  }

  async function handleDelete(id) {
    setDeletingIds(prev => new Set([...prev, id]));
    await base44.entities.CareHomeFile.delete(id);
    await qc.invalidateQueries({ queryKey: ["staff-documents", staffId] });
    await qc.invalidateQueries({ queryKey: ["staff-migrated-files", staffName] });
    setDeletingIds(prev => { const s = new Set(prev); s.delete(id); return s; });
  }

  async function handleUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const slug = staffName
        ? staffName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
        : staffId;

      // Direct Supabase Storage upload (the old base64 -> uploadStaffDocument
      // function path is dead off-platform). Staff docs land in care-home-files.
      const res = await uploadFileToSupabase(file, "uploadStaffDocument", { staffId, staffSlug: slug });
      if (!res.success || !res.file_url) throw new Error(res.error || "Upload failed");

      const { file_url, storage_path } = res;

      await base44.entities.CareHomeFile.create({
        care_home_slug: careHomeSlug || "abounding-peace-elderly-care",
        care_home_name: "Abounding Peace Elderly Care",
        section_slug: "staff",
        section_name: "Staff",
        primary_entity_type: "staff",
        primary_entity_id: staffId,
        primary_entity_name: staffName || "",
        file_name: file.name,
        file_type: file.type,
        file_url,
        original_url: file_url,
        card_title_or_source_group: activeTab,
        storage_path,
        match_confidence: "high",
        review_status: "classified",
        source: "uploaded",
        // Only store document_date for Time Cards
        ...(activeTab === "Time Cards" ? { document_date: timecardDate } : {}),
        // Renewal date only where the box is shown, and only when entered.
        ...(showRenewal && renewalDate ? { expiration_date: renewalDate } : {}),
      });

      setRenewalDate("");
      qc.invalidateQueries(["staff-documents", staffId]);
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  // Count files per category for badge display
  const countByCategory = {};
  files.forEach(f => {
    const g = f.card_title_or_source_group || f.section_name || "Other";
    countByCategory[g] = (countByCategory[g] || 0) + 1;
  });

  const activeFiles = files
    .filter(f => {
      const g = f.card_title_or_source_group || f.section_name || "Other";
      return g === activeTab;
    })
    // Sort time cards by document_date descending (newest first)
    .sort((a, b) => {
      if (activeTab !== "Time Cards") return 0;
      const da = a.document_date || "";
      const db = b.document_date || "";
      return db.localeCompare(da);
    });

  return (
    <Card>
      <CardHeader className="pb-0 pt-3 px-4">
        <div className="flex items-center justify-between gap-3 mb-3 max-md:flex-wrap">
          <CardTitle className="text-sm flex items-center gap-2">
            <FileText className="w-4 h-4 text-primary" />
            Documents ({files.length + lockedDocs.length})
          </CardTitle>

          <div className="flex items-center gap-2 max-md:flex-wrap">
            {lockedType && (
              <StaffLockedUpload
                staffId={staffId}
                docType={lockedType}
                existingCount={lockedForTab.length}
                onDone={refetchLocked}
                disabled={lockedStatus !== "ok"}
              />
            )}
            {/* Date picker — only shown on Time Cards tab */}
            {!lockedType && activeTab === "Time Cards" && (
              <div className="flex items-center gap-1.5">
                <Clock className="w-3 h-3 text-muted-foreground shrink-0" />
                <Input
                  type="date"
                  value={timecardDate}
                  onChange={e => setTimecardDate(e.target.value)}
                  className="h-7 text-xs w-36 px-2"
                />
              </div>
            )}
            {/* Renewal date for the next upload — CPR/First Aid only, optional */}
            {showRenewal && (
              <div className="flex items-center gap-1.5">
                <Label htmlFor="renewal-upload" className="text-[11px] text-muted-foreground whitespace-nowrap">
                  Renewal Date
                </Label>
                <Input
                  id="renewal-upload"
                  type="date"
                  value={renewalDate}
                  onChange={e => setRenewalDate(e.target.value)}
                  className="h-7 text-xs w-36 px-2"
                />
              </div>
            )}
            {!lockedType && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1.5"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
              {uploading ? "Uploading..." : "Upload"}
            </Button>
            )}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
            onChange={handleUpload}
          />
        </div>

        {/* Category Tabs */}
        <div className="flex gap-0 overflow-x-auto border-b border-border -mx-4 px-4 max-md:mx-0 max-md:px-0 max-md:flex-wrap max-md:gap-1.5 max-md:overflow-visible max-md:border-b-0">
          {DOC_CATEGORIES.map(cat => {
            const catLocked = staffLockedDocType(cat);
            const count = catLocked
              ? lockedDocs.filter(d => d.doc_type === catLocked).length
              : (countByCategory[cat] || 0);
            const isActive = activeTab === cat;
            return (
              <button
                key={cat}
                onClick={() => setActiveTab(cat)}
                className={`
                  flex items-center gap-1.5 px-3 py-2 text-xs font-medium whitespace-nowrap border-b-2 transition-colors shrink-0 max-md:min-h-9 max-md:rounded-full max-md:border
                  ${isActive
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"}
                `}
              >
                {catLocked && <Lock className="w-3 h-3" />}
                {TAB_LABELS[cat] || cat}
                {count > 0 && (
                  <span className={`
                    inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold min-w-[18px]
                    ${isActive ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}
                  `}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </CardHeader>

      <CardContent className="px-4 pb-4 pt-3">
        {lockedType ? (
          <StaffLockedList
            docs={lockedForTab}
            status={lockedStatus}
            label={activeTab}
            onChanged={refetchLocked}
          />
        ) : isLoading ? (
          <div className="flex justify-center py-6">
            <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : activeFiles.length === 0 ? (
          <EmptyState
            icon={activeTab === "Time Cards" ? Clock : FileText}
            title={`No ${activeTab} documents`}
            description={activeTab === "Time Cards"
              ? "Select a date and upload a time card above."
              : `Upload a file above to add it to ${activeTab}.`}
          />
        ) : (
          <div className="space-y-1">
            {activeFiles.map(f => (
              <div key={f.id} className="flex items-center gap-2 p-2 rounded-md hover:bg-accent group">
                <FileIcon fileType={f.file_type} />
                <StorageLink
                  value={f.file_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-foreground hover:text-primary flex-1 min-w-0 truncate flex items-center gap-1"
                >
                  {f.file_name}
                  <ExternalLink className="w-3 h-3 shrink-0 opacity-0 group-hover:opacity-60" />
                </StorageLink>
                {/* Show date badge for time cards */}
                {activeTab === "Time Cards" && f.document_date && (
                  <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded shrink-0">
                    {format(parseISO(f.document_date), "MMM d, yyyy")}
                  </span>
                )}
                {showRenewal && (
                  <RenewalDateInput file={f} onSaved={refreshFiles} />
                )}
                {f.review_status === "needs-review"
                  ? <AlertCircle className="w-3 h-3 text-amber-500 shrink-0" title="Needs Review" />
                  : <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" title="Classified" />}
                <button
                  onClick={() => handleDelete(f.id)}
                  disabled={deletingIds.has(f.id)}
                  className="opacity-0 group-hover:opacity-60 hover:opacity-100 transition-opacity p-1 rounded hover:bg-destructive/10 disabled:opacity-40"
                >
                  {deletingIds.has(f.id)
                    ? <Loader2 className="w-3 h-3 animate-spin text-destructive" />
                    : <Trash2 className="w-3 h-3 text-destructive" />}
                </button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}