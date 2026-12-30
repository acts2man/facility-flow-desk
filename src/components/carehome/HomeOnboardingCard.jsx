import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { getOverview } from "@/lib/staffOnboardingApi";

/** Onboarding and training status for the people shown on this home (scheduled within 30 days either way,
 *  or associated). Every rule is in public.staff_onboarding_overview(); the database decides who may see it. */
export default function HomeOnboardingCard({ facilityId }) {
  const q = useQuery({
    queryKey: ["home-onboarding", facilityId], enabled: Boolean(facilityId), retry: false,
    queryFn: async () => { const r = await getOverview(facilityId); if (!r.ok) throw new Error(r.error); return r.data || []; },
  });
  if (!facilityId || q.isError || !q.data || q.data.length === 0) return null;
  return (
    <Card data-testid="home-onboarding">
      <CardHeader><CardTitle className="text-base">Training and onboarding at this home</CardTitle></CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead><tr className="text-left text-muted-foreground">
            <th className="py-1 pr-3">Name</th><th className="pr-3">Next shift</th><th className="pr-3">Association</th>
            <th className="pr-3">Health / TB</th><th className="pr-3">Initial hours</th><th>Renewal due</th>
          </tr></thead>
          <tbody>
            {q.data.map((p) => (
              <tr key={p.staff_id} className="border-t">
                <td className="py-1 pr-3"><Link className="underline" to={`/staff/${p.staff_id}`}>{p.name}</Link></td>
                <td className="pr-3">{p.next_shift || "none"}</td>
                <td className="pr-3">{p.association ? <Badge variant="outline">{p.association}</Badge> : "none"}</td>
                <td className="pr-3">{p.health_screen_on && p.tb_test_on ? "done" : <span className="text-amber-700">needed</span>}</td>
                <td className="pr-3">{Number(p.initial_hours)} / 40{p.initial_completed_on ? " (done)" : ""}</td>
                <td>{p.renewal_due_on || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
