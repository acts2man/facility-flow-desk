import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { listAll } from "@/lib/paginatedFetch";
import { todayLA } from "@/lib/dateLA";
import { summarize } from "@/lib/complianceDocsSummary";

const STYLE = {
  expired: "bg-red-100 text-red-700",
  expiring: "bg-amber-100 text-amber-700",
  current: "bg-green-100 text-green-700",
  missing: "bg-slate-100 text-slate-600",
};
const text = (f) =>
  f.state === "expired" ? `Expired ${f.expiration_date}` :
  f.state === "expiring" ? `Expires ${f.expiration_date} (${f.days} days)` :
  f.state === "missing" ? "None on file" : `Current until ${f.expiration_date}`;

// One summary of every expired or soon-to-expire LIC 602 / 603 / 625 and TB test for the residents living in this home.
export default function ComplianceDocsTab({ residents = [] }) {
  const ids = residents.map((r) => r.id).sort().join(",");
  const { data, isLoading } = useQuery({
    queryKey: ["compliance-docs", ids],
    enabled: residents.length > 0,
    queryFn: async () => {
      const set = new Set(residents.map((r) => r.id));
      const [a, b, c, d] = await Promise.all([
        listAll("LIC602Record"), listAll("LIC603Record"), listAll("LIC625Record"), listAll("TbTestRecord"),
      ]);
      const keep = (rows) => (rows || []).filter((r) => set.has(r.resident_id));
      return { lic602: keep(a), lic603: keep(b), lic625: keep(c), tb: keep(d) };
    },
  });
  const sum = summarize(residents, data || {}, todayLA());
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Compliance docs (LIC 602 / 603 / 625 and TB test)</CardTitle></CardHeader>
        <CardContent className="px-4 pb-4 space-y-3">
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge className={STYLE.expired}>{sum.counts.expired} expired</Badge>
            <Badge className={STYLE.expiring}>{sum.counts.expiring} expiring in 30 days</Badge>
            <Badge className={STYLE.missing}>{sum.counts.missing} none on file</Badge>
          </div>
          {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
          {!isLoading && sum.flagged.length === 0 && (
            <p className="text-sm text-muted-foreground">No expired or expiring forms for the residents in this home.</p>
          )}
          {sum.flagged.map(({ resident, forms }) => (
            <div key={resident.id} className="border border-border rounded-lg p-3" data-testid="compliance-docs-row">
              <Link to={`/residents/${resident.id}?tab=compliance`} className="text-sm font-medium hover:underline">
                {resident.first_name} {resident.last_name}
              </Link>
              <div className="mt-1 grid sm:grid-cols-2 lg:grid-cols-4 gap-1">
                {forms.map((f) => (
                  <div key={f.key} className="text-xs"><span className="font-semibold">{f.label}:</span>{" "}
                    <span className={`px-1.5 py-0.5 rounded ${STYLE[f.state]}`}>{text(f)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
