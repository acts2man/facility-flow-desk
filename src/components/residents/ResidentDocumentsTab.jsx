import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { FileText, Image, ExternalLink, ChevronDown, ChevronUp, Paperclip, Mail, AlertTriangle, Lock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import EmptyState from "@/components/EmptyState";
import SensitiveDocLink from "@/components/security/SensitiveDocLink";
import PinLockedDocActions from "@/components/security/PinLockedDocActions";
import { isPinLockedDocType } from "@/lib/pinLockedDocTypes";

// Friendly labels for ResidentDocument.document_type values.
// Keep in sync with base44/entities/ResidentDocument.jsonc enum.
const RD_TYPE_LABELS = {
  lic_601:                       "LIC 601 Identification and Emergency Information",
  lic_602:                       "LIC 602A Physician's Report",
  lic_603:                       "LIC 603A Resident Appraisal",
  lic_625:                       "LIC 625 Appraisal/Needs and Services Plan",
  tb_test:                       "TB Test",
  lic_603_preplacement:          "LIC 603 Pre-Placement Appraisal",
  lic_604a:                      "LIC 604A Admission Agreement",
  insurance_card:                "Insurance Card",
  tb_test:                       "TB Test",
  house_rules:                   "House Rules",
  admission_agreement_addendum:  "Admission Agreement Addendum",
  cheema_packet:                 "Cheema Packet",
  form_603:                      "Form 603",
  form_604:                      "Form 604",
  rate_justification:            "Rate Justification Letter",
  mc_scorecard:                  "MC Scorecard",
  discharge_paperwork:           "Hospital/ER Discharge Paperwork",
  poi_charity_letter:            "POI / Charity Letter",
  loa:                           "LOA / Authorization",
  sba:                           "SBA (Statement of Benefits Authorization)",
  sba_cover_sheet:               "SBA Cover Sheet (Bed Lease)",
  recuperative_agreement:        "Recuperative Agreement",
  face_sheet:                    "Face Sheet",
  lic_603_personal_rights:       "LIC 603 Personal Rights",
  lic_621_personal_property:     "LIC 621 Personal Property & Valuables",
  lic_9158_telecommunications:   "LIC 9158 Telecommunications Device Notification",
  lic_627_emergency_consent:     "LIC 627 Consent For Emergency Medical Treatment",
  optional_fees_and_services:    "Optional Fees and Services",
  rate_change_addendum:          "Rate Change Addendum",
  drivers_license:               "Driver's License/ID Card",
  ach_cc_form:                   "ACH / Credit Card Form",
  social_security_card:          "Social Security Card",
  calaim_contract:               "CalAIM Contract",
  ssi_award_letter:              "SSI/SSA Award Letter",
  medi_cal_noa_letter:           "Medi-Cal Approval Notice of Action Letter",
  medi_cal_renewal_letter:       "Medi-Cal Benefits Renewal Letter",
  mastercare_breach_notice:      "MasterCare Breach Notice",
  medi_cal_submission_receipt:   "Medi-Cal Submission Receipt",
  medi_cal_renewal_packet:       "Medi-Cal Renewal Packet",
  mc_382_authorized_rep:         "MC 382 Authorized Representative",
  mc_383_authorized_rep_org:     "MC 383 Authorized Representative for Organizations",
  medi_cal_sworn_statement_gen_853: "Medi-Cal Sworn Statement GEN 853",
  medi_cal_approval_letter:      "Medi-Cal Approval Letter",
  mc_604_ips:                    "MC 604 IPS Additional Income and Property",
  conservatorship_packet:        "Conservatorship Packet",
  payee_application:             "Payee Application",
  medication_list:               "Medication List",
  after_visit_summary:           "After Visit Summary",
  pcs_form:                      "PCS Form",
  move_out_form:                 "Move-Out Form (Self-Discharge)",
  other:                         "Other",
};

function inferFileTypeFromUrl(url) {
  if (!url) return "";
  const lower = url.split("?")[0].toLowerCase();
  if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".gif") || lower.endsWith(".webp")) {
    return "image/*";
  }
  return "";
}

function FileIcon({ fileType }) {
  if (fileType?.startsWith("image/")) return <Image className="w-4 h-4 text-blue-500 shrink-0" />;
  return <FileText className="w-4 h-4 text-red-500 shrink-0" />;
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

// Email attachments live in CommunicationAttachment, not CareHomeFile or
// ResidentDocument, so they need a different click handler (mint a fresh
// Supabase signed URL via the backend instead of using a stored public URL).
// Encapsulate the difference here so the rendering code stays uniform.
//
// We accept the row's filename as a second arg so the synthesized anchor
// can carry a `download` hint — same popup-blocker workaround the thread
// panel uses (see comment in GHLThreadPanel.jsx openAttachment).
async function openEmailAttachment(rawAttachmentId, filename) {
  console.log("[ResidentDocumentsTab] click for attachment", rawAttachmentId, filename);
  try {
    const resp = await base44.functions.invoke("getCommunicationAttachmentUrl", {
      attachment_id: rawAttachmentId,
    });
    console.log("[ResidentDocumentsTab] raw response:", resp);
    const url = resp?.data?.signed_url ?? resp?.signed_url;
    console.log("[ResidentDocumentsTab] extracted URL:", url);
    if (!url) {
      console.error("[ResidentDocumentsTab] no signed_url returned:", resp);
      return;
    }

    // Fetch the file as a blob and trigger a download from a same-origin
    // blob: URL. Cross-origin URLs (Supabase signed URLs) ignore the
    // <a download> attribute and just navigate a new tab to the file;
    // buffering through a blob: URL turns the download into a same-origin
    // transfer where `download` is honored. See the same comment in
    // GHLThreadPanel.openAttachment for the full rationale + tradeoffs.
    console.log("[ResidentDocumentsTab] fetching file content");
    const fileResp = await fetch(url);
    if (!fileResp.ok) {
      console.error("[ResidentDocumentsTab] fetch failed:", fileResp.status, fileResp.statusText);
      return;
    }
    const blob = await fileResp.blob();
    const blobUrl = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename || "download";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

    console.log("[ResidentDocumentsTab] download triggered for", filename);
  } catch (err) {
    console.error("[ResidentDocumentsTab] download failed:", err);
  }
}

export default function ResidentDocumentsTab({ residentId }) {
  const [expanded, setExpanded] = useState(true);

  // Documents arrive from three distinct entities and we render them in a single
  // unified list. CareHomeFile is the Trello-migration store; ResidentDocument
  // is what newer upload paths (LOA renewal, WrapPacket, Compliance tab,
  // Activation, Trello import) write to; CommunicationAttachment holds email
  // attachments that were auto-linked to this resident via their parent
  // CommunicationThread. We use three separate useQuery hooks so each entity's
  // existing invalidation key keeps working without any caller changes:
  //   - ["resident-documents", residentId]       → CareHomeFile
  //   - ["resident-docs", residentId]            → ResidentDocument
  //   - ["resident-email-attachments", id]       → CommunicationAttachment
  const { data: careHomeFiles = [], isLoading: loadingChf } = useQuery({
    queryKey: ["resident-documents", residentId],
    queryFn: () =>
      base44.entities.CareHomeFile.filter({
        primary_entity_type: "resident",
        primary_entity_id: residentId,
      }),
    enabled: !!residentId,
  });

  const { data: residentDocs = [], isLoading: loadingRd } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: emailAttachments = [], isLoading: loadingAttachments } = useQuery({
    queryKey: ["resident-email-attachments", residentId],
    queryFn: () =>
      base44.entities.CommunicationAttachment.filter({ resident_id: residentId }).catch(() => []),
    enabled: !!residentId,
  });

  const isLoading = loadingChf || loadingRd || loadingAttachments;

  // Normalize all three shapes to a single row format. Prefixed ids prevent
  // React-key collisions between entities that may share numeric ids.
  // `source_entity` drives the per-row rendering branch in the JSX below.
  const normalizedChf = careHomeFiles.map(f => ({
    id: `chf_${f.id}`,
    raw_id: f.id,
    name: f.file_name || "Untitled",
    file_url: f.file_url,
    file_type: f.file_type || inferFileTypeFromUrl(f.file_url),
    uploaded_at: f.uploaded_at || f.created_date || null,
    uploaded_by: f.uploaded_by || null,
    group: f.section_name || "Other",
    source_entity: "CareHomeFile",
  }));

  const normalizedRd = residentDocs.map(d => ({
    id: `rd_${d.id}`,
    raw_id: d.id,
    name: d.document_name || "Untitled",
    file_url: d.file_url,
    file_type: inferFileTypeFromUrl(d.file_url),
    uploaded_at: d.uploaded_at || d.created_date || null,
    uploaded_by: d.uploaded_by || null,
    group: RD_TYPE_LABELS[d.document_type] || d.document_type || "Other",
    source_entity: "ResidentDocument",
    document_type: d.document_type,
  }));

  // Email attachments don't have a public `file_url` — clicking mints a fresh
  // signed URL via getCommunicationAttachmentUrl. We carry the original
  // attachment id, content type, size, and download status so the render
  // branch can disable unavailable rows and label them with the failure reason.
  const normalizedEmail = emailAttachments.map(a => ({
    id: `att_${a.id}`,
    raw_id: a.id,
    name: a.filename || "Untitled",
    file_url: null,
    file_type: a.content_type || "",
    uploaded_at: a.created_date || null,
    uploaded_by: null,
    group: "Email Attachments",
    source_entity: "CommunicationAttachment",
    size: a.size || 0,
    download_status: a.download_status || "pending",
    download_error: a.download_error || null,
  }));

  const merged = [...normalizedChf, ...normalizedRd, ...normalizedEmail].sort((a, b) => {
    const ta = a.uploaded_at ? new Date(a.uploaded_at).getTime() : 0;
    const tb = b.uploaded_at ? new Date(b.uploaded_at).getTime() : 0;
    return tb - ta;
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  if (merged.length === 0) {
    return <EmptyState icon={FileText} title="No documents" description="No documents have been linked to this resident yet." />;
  }

  // Group by section/document_type label, preserving the most-recent-first order
  // by inserting groups in encounter order.
  const groups = {};
  for (const row of merged) {
    if (!groups[row.group]) groups[row.group] = [];
    groups[row.group].push(row);
  }

  return (
    <Card>
      <CardHeader className="pb-2 pt-3 px-4">
        <button
          className="flex items-center justify-between w-full"
          onClick={() => setExpanded(e => !e)}
        >
          <div className="flex items-center gap-2">
            <Paperclip className="w-4 h-4 text-primary" />
            <CardTitle className="text-sm">Linked Documents ({merged.length})</CardTitle>
          </div>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="w-4 h-4 text-muted-foreground" />
          )}
        </button>
      </CardHeader>

      {expanded && (
        <CardContent className="px-4 pb-4 pt-0 space-y-3">
          {Object.entries(groups).map(([groupName, groupRows]) => (
            <div key={groupName}>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">
                {groupName}
              </p>
              <div className="space-y-1">
                {groupRows.map(row => {
                  // CommunicationAttachment rows use a button + signed-URL
                  // handler; download_status === 'downloaded' is the only
                  // state where the bytes are actually retrievable.
                  if (row.source_entity === "CommunicationAttachment") {
                    const isAvailable = row.download_status === "downloaded";
                    return (
                      <button
                        key={row.id}
                        type="button"
                        disabled={!isAvailable}
                        onClick={() => isAvailable && openEmailAttachment(row.raw_id, row.name)}
                        className="flex items-center gap-2 p-2 rounded-md hover:bg-accent transition-colors group w-full text-left disabled:cursor-not-allowed disabled:opacity-60"
                        title={isAvailable ? `${row.name} — opens in a new tab` : `Unavailable: ${row.download_error || row.download_status}`}
                      >
                        {isAvailable
                          ? <FileIcon fileType={row.file_type} />
                          : <AlertTriangle className="w-4 h-4 text-muted-foreground shrink-0" />}
                        <span className="text-xs text-foreground group-hover:text-primary flex-1 min-w-0 truncate">
                          {row.name}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded-full shrink-0"
                          title="Received as an email attachment"
                        >
                          <Mail className="w-2.5 h-2.5" />
                          Email
                        </span>
                        {isAvailable && row.size > 0 && (
                          <span className="text-[0.625rem] text-muted-foreground shrink-0">
                            {formatBytes(row.size)}
                          </span>
                        )}
                        {isAvailable && (
                          <ExternalLink className="w-3 h-3 text-muted-foreground group-hover:text-primary shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                        )}
                      </button>
                    );
                  }

                  // PIN-locked ResidentDocument rows (ach_cc_form): no file
                  // name and no link; the lock button opens the PIN prompt.
                  if (row.source_entity === "ResidentDocument" && isPinLockedDocType(row.document_type)) {
                    return (
                      <div key={row.id} className="flex items-center gap-2 p-2 rounded-md">
                        <Lock className="w-4 h-4 text-red-600 shrink-0" />
                        <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">
                          Locked{row.uploaded_at ? ` · ${new Date(row.uploaded_at).toLocaleDateString()}` : ""}
                        </span>
                        <PinLockedDocActions
                          documentId={row.raw_id}
                          viewClassName="inline-flex items-center justify-center h-6 w-6 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground"
                        />
                      </div>
                    );
                  }

                  // CareHomeFile and ResidentDocument rows share the simple
                  // public-URL anchor renderer; an "RD" badge tags the new
                  // ResidentDocument source so the care team can tell which
                  // store a row came from. ResidentDocument rows whose
                  // document_type is flagged sensitive (cheema_packet, etc.)
                  // route through SensitiveDocLink, which gates the open
                  // action behind the one-PIN flow. CareHomeFile rows pass
                  // documentType=undefined → SensitiveDocLink renders a
                  // plain anchor with unchanged behavior.
                  return (
                    <SensitiveDocLink
                      key={row.id}
                      documentType={row.source_entity === "ResidentDocument" ? row.document_type : undefined}
                      documentId={row.raw_id}
                      residentId={residentId}
                      fileUrl={row.file_url}
                      className="flex items-center gap-2 p-2 rounded-md hover:bg-accent transition-colors group text-left w-full"
                    >
                      <FileIcon fileType={row.file_type} />
                      <span className="text-xs text-foreground group-hover:text-primary flex-1 min-w-0 truncate">
                        {row.name}
                      </span>
                      {row.source_entity === "ResidentDocument" && (
                        <span
                          className="text-[10px] text-muted-foreground/70 shrink-0"
                          title="Stored as ResidentDocument"
                        >
                          RD
                        </span>
                      )}
                      <ExternalLink className="w-3 h-3 text-muted-foreground group-hover:text-primary shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                    </SensitiveDocLink>
                  );
                })}
              </div>
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}
