import React from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getSignedUrlForPath } from "@/lib/facilityDocumentsData";
import StorageLink from "@/components/ui/StorageLink";
import { scanFilesOf } from "@/lib/incidentReports";

// Incident reports on file for ONE home, including residents who have since left or passed away (the overseer cannot
// open a former resident's page). Reads only: incident_report rows filed under this home and the home's own paper
// reports (documents). Nothing here reads or changes a resident record.
export default function PastIncidentReportsCard({ facilityId }) {
  const { data, isLoading } = useQuery({
    queryKey: ["home-incident-reports", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const { data: ch } = await supabase.from("care_home").select("id").eq("facility_id", facilityId);
      const homeIds = [facilityId, ...(ch || []).map((c) => c.id)];
      const [{ data: reports, error: e1 }, { data: papers, error: e2 }] = await Promise.all([
        supabase.from("incident_report").select("*").in("care_home_id", homeIds).order("reported_at", { ascending: false }),
        supabase.from("facility_document").select("id,title,storage_path,uploaded_at,is_archived").eq("facility_id", facilityId)
          .ilike("title", "%incident%").order("uploaded_at", { ascending: false }),
      ]);
      if (e1) throw e1;
      if (e2) throw e2;
      return { reports: reports || [], papers: (papers || []).filter((d) => !d.is_archived) };
    },
  });
  const open = async (path) => {
    const url = await getSignedUrlForPath(path, 300);
    if (url) window.open(url, "_blank", "noopener");
  };
  const reports = data?.reports || [];
  const papers = data?.papers || [];
  if (isLoading || (reports.length === 0 && papers.length === 0)) return null;
  return (
    <Card className="mt-4">
      <CardHeader className="pb-2"><CardTitle className="text-sm">Incident reports on file for this home (current and past residents)</CardTitle></CardHeader>
      <CardContent className="space-y-1 text-sm">
        {reports.map((r) => (
          <div key={r.id} className="border-b last:border-0 py-1">
            <span className="font-medium">{r.incident_type || "Incident"}</span>
            <span className="text-muted-foreground"> · {r.reported_at ? format(new Date(r.reported_at), "MMM d, yyyy") : "no date"} · {r.status || "Open"}</span>
            {scanFilesOf(r).map((f, i) => <span key={i} className="ml-2"><StorageLink value={f.file_url} className="text-primary underline">{f.name || "Copy"}</StorageLink></span>)}
          </div>
        ))}
        {papers.map((d) => (
          <div key={d.id} className="border-b last:border-0 py-1">
            <button type="button" className="text-primary underline text-left" onClick={() => open(d.storage_path)}>{(d.title || "Paper report").replace(/ \(from Trello\)$/, "")}</button>
            <span className="text-muted-foreground"> · paper report{d.uploaded_at ? ` · ${format(new Date(d.uploaded_at), "MMM d, yyyy")}` : ""}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
