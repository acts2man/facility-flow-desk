import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Phone, Mail, MessageSquare, User, Paperclip, AlertCircle, FileText } from "lucide-react";
import StorageLink from "@/components/ui/StorageLink";
import { useCanReadBillingDocuments, openableAttachmentUrls } from "@/hooks/useCanReadBillingDocuments";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const OUTCOME_LABELS = {
  no_answer:        "No answer",
  left_voicemail:   "Left voicemail",
  spoke_to_rp:      "Spoke to contact",
  payment_promised: "Promised to pay",
  payment_received: "Payment received",
  disputed:         "Disputed",
  refused:          "Refused to pay",
  escalated:        "Escalated",
  bad_contact:      "Wrong number / bad contact",
  note:             "Collections note",
  other:            "Other",
};

const OUTCOME_COLORS = {
  no_answer:        "bg-gray-100 text-gray-700",
  left_voicemail:   "bg-blue-100 text-blue-700",
  spoke_to_rp:      "bg-emerald-100 text-emerald-700",
  payment_promised: "bg-blue-100 text-blue-700",
  payment_received: "bg-emerald-100 text-emerald-700",
  disputed:         "bg-red-100 text-red-700",
  refused:          "bg-red-100 text-red-700",
  escalated:        "bg-amber-100 text-amber-800 font-semibold",
  bad_contact:      "bg-gray-100 text-gray-600",
  note:             "bg-slate-100 text-slate-700",
  other:            "bg-gray-100 text-gray-700",
};

const METHOD_ICON = {
  phone:     Phone,
  text:      MessageSquare,
  email:     Mail,
  in_person: User,
  mail:      FileText,
  other:     FileText,
};

const METHOD_LABELS = {
  phone:     "Phone",
  text:      "Text",
  email:     "Email",
  in_person: "In person",
  mail:      "Mail",
  other:     "Other",
};

function getFileName(url) {
  if (!url) return "Attachment";
  try {
    const last = url.split("/").pop() || "Attachment";
    return last.split("?")[0] || "Attachment";
  } catch { return "Attachment"; }
}

/**
 * Evidence links on one collection effort (collection_effort.attachment_urls, billing-documents bucket). Each link is a
 * StorageLink: signed at click time, the stored link as the fallback. A login that may not read billing-documents gets no
 * row at all (src/lib/storageReadAccess.js), not a row of links that lead nowhere.
 */
export function EffortAttachments({ urls }) {
  const canRead = useCanReadBillingDocuments();
  const all = Array.isArray(urls) ? urls : [];
  if (openableAttachmentUrls(all, canRead).length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5">
      {all.map((url, i) => (
        <StorageLink key={i} value={url}
           className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-xs bg-muted/40 hover:bg-muted text-primary hover:underline">
          <Paperclip className="w-3 h-3" />
          <span className="truncate max-w-[160px]">{getFileName(url)}</span>
        </StorageLink>
      ))}
    </div>
  );
}

export default function CollectionEffortTimeline({ collectionCaseId }) {
  const who = usePersonLabel();
  const { data: efforts = [], isLoading } = useQuery({
    queryKey: ["case-efforts", collectionCaseId],
    queryFn: () => base44.entities.CollectionEffort.filter({ collection_case_id: collectionCaseId }, "-contact_date", 200),
    enabled: !!collectionCaseId,
    staleTime: 15_000,
  });

  if (isLoading) {
    return <div className="text-xs text-muted-foreground py-4">Loading timeline…</div>;
  }
  if (efforts.length === 0) {
    return <div className="text-xs text-muted-foreground py-4">No collection efforts logged yet.</div>;
  }

  return (
    <div className="space-y-2">
      {efforts.map(e => {
        const Icon = METHOD_ICON[e.contact_method] || FileText;
        const outcomeLabel = OUTCOME_LABELS[e.outcome] || e.outcome || "—";
        const outcomeColor = OUTCOME_COLORS[e.outcome] || "bg-gray-100 text-gray-700";
        const methodLabel = METHOD_LABELS[e.contact_method] || e.contact_method || "—";
        const isEscalation = e.outcome === "escalated";

        return (
          <div key={e.id} className={`flex items-start gap-3 py-2.5 px-3 rounded-lg border ${isEscalation ? "border-amber-300 bg-amber-50/50" : ""}`}>
            <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${isEscalation ? "text-amber-600" : "text-muted-foreground"}`} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap text-sm">
                <span className="font-medium">{e.contact_date ? format(parseISO(e.contact_date), "MMM d, yyyy") : "—"}</span>
                <span className="text-muted-foreground">·</span>
                <span className="text-muted-foreground">{methodLabel}</span>
                <Badge className={`text-[10px] border-0 ${outcomeColor}`}>{outcomeLabel}</Badge>
                {e.contact_relationship && (
                  <span className="text-xs text-muted-foreground">to {e.contact_relationship}{e.contact_name ? ` (${e.contact_name})` : ""}</span>
                )}
              </div>

              {/* Escalation extras */}
              {isEscalation && (e.escalated_to_role || e.escalated_to_user) && (
                <div className="text-xs mt-1 flex items-center gap-1 text-amber-800">
                  <AlertCircle className="w-3 h-3" />
                  <span>Escalated to {e.escalated_to_role || "—"}{e.escalated_to_user ? ` · ${e.escalated_to_user}` : ""}</span>
                </div>
              )}

              {/* Notes / reason */}
              {e.notes && <p className="text-xs text-foreground mt-1 whitespace-pre-wrap">{e.notes}</p>}

              {/* PTP detail */}
              {(e.amount_promised || e.promise_date) && (
                <p className="text-xs text-blue-700 mt-1">
                  Promise: ${(e.amount_promised || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  {e.promise_date ? ` by ${e.promise_date}` : ""}
                </p>
              )}

              {/* Payment detail */}
              {e.amount_collected > 0 && (
                <p className="text-xs text-emerald-700 mt-1">
                  Payment received: ${(e.amount_collected || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  {e.payment_method ? ` · ${e.payment_method}` : ""}
                  {e.payment_reference ? ` · ref ${e.payment_reference}` : ""}
                </p>
              )}

              {/* Attachments — stored billing-documents links, signed at click time (StorageLink) */}
              <EffortAttachments urls={e.attachment_urls} />
            </div>

            <div className="text-right text-xs text-muted-foreground shrink-0">
              {e.performed_by && <p className="truncate max-w-[140px]">{who(e.performed_by)}</p>}
              {e.follow_up_date && <p className="text-blue-700">F/U: {e.follow_up_date}</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
