import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { FileText } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/lib/supabaseClient";
import { documentTypeLabel, formatFileSize, listDocumentsForStaff } from "@/lib/facilityDocumentsData";
import FacilityDocumentPreview from "@/components/carehome/operations/FacilityDocumentPreview";
import { fmtDate } from "@/components/carehome/operations/opsUi";

// Staff association confirmations and LIC 500 reports uploaded on a care home's Staff Association tab and linked to this worker
// (facility_document.staff_id). The files live with the home; this lists them on the worker's profile. Draws nothing when there are none.
export default function StaffLinkedDocuments({ staffId }) {
  const [previewing, setPreviewing] = useState(null);
  const { data: docs = [] } = useQuery({
    queryKey: ["staff-linked-documents", staffId],
    queryFn: () => listDocumentsForStaff(staffId),
    enabled: !!staffId,
  });
  const facilityIds = [...new Set(docs.map(d => d.facility_id).filter(Boolean))];
  const { data: facilities = [] } = useQuery({
    queryKey: ["staff-linked-documents-homes", facilityIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase.from("facility").select("id, name").in("id", facilityIds).limit(500);
      if (error) throw error;
      return data || [];
    },
    enabled: facilityIds.length > 0,
  });
  const homeName = (id) => (facilities.find(f => f.id === id)?.name || "Care home");

  if (!docs.length) return null;
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Staff association documents ({docs.length})</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {docs.map(d => (
          <div key={d.id} className="flex items-start gap-3 text-sm">
            <FileText className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
            <div className="min-w-0">
              <button type="button" onClick={() => setPreviewing(d)} className="font-medium text-left hover:text-primary hover:underline break-all">
                {d.title || d.file_name}
              </button>
              <p className="text-xs text-muted-foreground">
                {documentTypeLabel(d.document_type)} · {fmtDate(d.uploaded_at)} · {formatFileSize(d.file_size_bytes)} ·{" "}
                <Link className="text-primary hover:underline" to={`/care-home?facility_id=${d.facility_id}&tab=staff-association`}>
                  {homeName(d.facility_id).replace(/^#\d+\s*/, "")}
                </Link>
              </p>
            </div>
          </div>
        ))}
        <FacilityDocumentPreview doc={previewing} onClose={() => setPreviewing(null)} />
      </CardContent>
    </Card>
  );
}
