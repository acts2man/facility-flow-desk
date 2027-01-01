import React, { useEffect, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2 } from "lucide-react";
import WalkthroughEntry from "./WalkthroughEntry";
import PracticeBanner from "./PracticeBanner";
import TodayRhythmSection from "./TodayRhythmSection";
import UpcomingDutiesSection from "./UpcomingDutiesSection";
import TrainingLiveSection from "./TrainingLiveSection";
import TodayAppointmentsSection from "./TodayAppointmentsSection";
import { overseerToday } from "@/lib/overseerPortalApi";
import { categoryLabel, facilityArg, NOT_AVAILABLE } from "@/lib/overseerWalkthroughLogic";
import { walkthroughStatusLabel, walkthroughAction, carriedOverLabel, orderHomes, isCarriedOver } from "@/lib/overseerTodayList";


/** Props: facilityId (string|null), isPractice. */
export default function OverseerToday({ facilityId = null, isPractice = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState(null); // { facilityId, home }
  const [rhythmKey, setRhythmKey] = useState(0); // bumped when a walkthrough is submitted, so the Tuesday ranking is read again

  const load = useCallback(async () => {
    setData(null); setError("");
    const r = await overseerToday(facilityArg(isPractice, facilityId));
    if (r?.ok) setData(r); else { setError(r?.error || NOT_AVAILABLE); setData({ homes: [], tasks: [] }); }
  }, [facilityId, isPractice]);
  useEffect(() => { load(); }, [load]);
  // Reload in place (no spinner), so the Training section keeps its message after a form is taken over.
  const refresh = async () => {
    const r = await overseerToday(facilityArg(isPractice, facilityId));
    if (r?.ok) setData(r);
    setRhythmKey((k) => k + 1);
  };

  if (form) {
    return <WalkthroughEntry facilityId={form.facilityId} isPractice={isPractice} careHome={form.home} onDone={() => { setForm(null); setRhythmKey((k) => k + 1); load(); }} />;
  }
  if (!data) return <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;

  const homes = data.homes?.length ? data.homes : isPractice ? [{ facility_id: null, name: "Practice Home", walkthrough: { status: "none" }, open_tasks: 0, overdue_tasks: 0 }] : [];
  return (
    <div className="space-y-4 p-1">
      {isPractice && <PracticeBanner />}
      {/* Today's resident appointments (that home only when one is open). A list, not a task; draws nothing when there are none. */}
      {!isPractice && <TodayAppointmentsSection facilityId={facilityId} refreshKey={rhythmKey} />}
      {/* Tuesday / Wednesday ranking: all-homes view only (not a single home, not the practice home). Draws nothing unless the switch is on and the ranking answered; the plain list below is always drawn. */}
      {facilityId == null && !isPractice && <TodayRhythmSection refreshKey={rhythmKey} />}
      {/* Duties issued before their due day (walkthrough the Friday before, scorecards the day before). All-homes view only; draws nothing on any failure. */}
      {facilityId == null && !isPractice && <UpcomingDutiesSection refreshKey={rhythmKey} />}
      {facilityId == null && !isPractice && <TrainingLiveSection onChanged={refresh} />}
      {error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!error && homes.length === 0 && <p className="text-sm text-muted-foreground">No homes to show yet.</p>}
      {orderHomes(homes).map((h) => (
        <div key={h.facility_id || "practice"} className={`rounded-lg border p-3 space-y-2 ${isCarriedOver(h) ? "border-amber-400 bg-amber-50" : ""}`} data-testid="overseer-home-row" data-carried={isCarriedOver(h) ? "true" : "false"}>
          {isCarriedOver(h) && <div className="text-xs font-semibold text-amber-800" data-testid="carried-over">{carriedOverLabel(h)}</div>}
          <div className="font-semibold">{h.home_number ? `#${h.home_number} ` : ""}{h.name}</div>
          <div className="text-sm text-muted-foreground">
            This week's walkthrough: {walkthroughStatusLabel(h)}. Open tasks: {h.open_tasks ?? 0}. Overdue: {h.overdue_tasks ?? 0}.
          </div>
          {walkthroughAction(h) && (
            <Button onClick={() => setForm({ facilityId: h.facility_id, home: h })}>{walkthroughAction(h)}</Button>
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
