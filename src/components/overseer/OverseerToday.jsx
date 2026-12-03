import React, { useEffect, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2 } from "lucide-react";
import { WalkthroughEntry } from "./Slice2Mounts";
import PracticeBanner from "./PracticeBanner";
import { overseerToday } from "@/lib/overseerPortalApi";
import { categoryLabel, facilityArg, NOT_AVAILABLE } from "@/lib/overseerWalkthroughLogic";

const WT_LABEL = { none: "Not started", draft: "In progress", submitted: "Submitted" };

/** Props: facilityId (string|null), isPractice, guidedVisit (true | false | null while the rules load; set by CareHomeDetail). */
export default function OverseerToday({ facilityId = null, isPractice = false, guidedVisit = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState(null); // { facilityId, home }

  const load = useCallback(async () => {
    setData(null); setError("");
    const r = await overseerToday(facilityArg(isPractice, facilityId));
    if (r?.ok) setData(r); else { setError(r?.error || NOT_AVAILABLE); setData({ homes: [], tasks: [] }); }
  }, [facilityId, isPractice]);
  useEffect(() => { load(); }, [load]);

  if (form) {
    return <WalkthroughEntry guided={guidedVisit} facilityId={form.facilityId} isPractice={isPractice} careHome={form.home} onDone={() => { setForm(null); load(); }} />;
  }
  if (!data) return <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;

  const homes = data.homes?.length ? data.homes : isPractice ? [{ facility_id: null, name: "Practice Home", walkthrough: { status: "none" }, open_tasks: 0, overdue_tasks: 0 }] : [];
  return (
    <div className="space-y-4 p-1">
      {isPractice && <PracticeBanner />}
      {error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!error && homes.length === 0 && <p className="text-sm text-muted-foreground">No homes to show yet.</p>}
      {homes.map((h) => (
        <div key={h.facility_id || "practice"} className="rounded-lg border p-3 space-y-2">
          <div className="font-semibold">{h.home_number ? `#${h.home_number} ` : ""}{h.name}</div>
          <div className="text-sm text-muted-foreground">
            This week's walkthrough: {WT_LABEL[h.walkthrough?.status] || WT_LABEL.none}. Open tasks: {h.open_tasks ?? 0}. Overdue: {h.overdue_tasks ?? 0}.
          </div>
          {h.walkthrough?.status !== "submitted" && (
            <Button onClick={() => setForm({ facilityId: h.facility_id, home: h })}>Start this week's walkthrough</Button>
          )}
        </div>
      ))}
      <div className="space-y-2">
        <h3 className="font-semibold text-sm">Tasks</h3>
        {(data.tasks || []).length === 0 && <p className="text-sm text-muted-foreground">No tasks right now.</p>}
        {(data.tasks || []).map((t) => (
          <div key={t.id} className="rounded border p-2 text-sm flex flex-wrap items-center gap-2">
            <span className="font-medium">{t.title}</span>
            <Badge variant="outline">{categoryLabel(t.category)}</Badge>
            {t.due_date && <span className="text-muted-foreground">Due {t.due_date}</span>}
            {t.urgent && <Badge className="bg-red-600 text-white">Urgent</Badge>}
            {t.is_practice && <Badge variant="outline">Practice</Badge>}
          </div>
        ))}
      </div>
    </div>
  );
}
