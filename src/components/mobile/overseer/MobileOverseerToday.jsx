// Administrator Overseer: the phone Today screen (rendered by MobileHome at "/" below 768px).
// Same data and the same rules as the desktop OverseerDashboard + OverseerToday (CONTRACT sections 1 and 8):
//   loading            -> spinner
//   no access / closed -> the holding message, her home links and Practice Home
//   open               -> one card per home (walkthrough status, open/overdue tasks, Open home, Start walkthrough), then tasks
// Phone layout: one column, full-width cards, every tap target at least 44px tall. Every link goes through
// OverseerLinkCard, which only renders a link overseerCanOpen() allows.
import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { holdingMessage, overseerHomeLinks } from "@/lib/overseerAccess";
import { PRACTICE_HOME_LABEL, PRACTICE_HOME_PATH } from "@/lib/myHomesNav";
import { overseerToday } from "@/lib/overseerPortalApi";
import { categoryLabel, NOT_AVAILABLE } from "@/lib/overseerWalkthroughLogic";
import { walkthroughStatusLabel, walkthroughAction, carriedOverLabel, orderHomes, isCarriedOver } from "@/lib/overseerTodayList";
import WalkthroughEntry from "@/components/overseer/WalkthroughEntry";
import TodayRhythmSection from "@/components/overseer/TodayRhythmSection";
import UpcomingDutiesSection from "@/components/overseer/UpcomingDutiesSection";
import TrainingLiveSection from "@/components/overseer/TrainingLiveSection";
import TodayAppointmentsSection from "@/components/overseer/TodayAppointmentsSection";
import OverseerLinkCard from "./OverseerLinkCard";

export const OVERSEER_TODAY_PHONE_KEY = ["overseer-today-phone"];


function homeLabel(h) {
  return `${h.home_number ? `#${h.home_number} ` : ""}${h.name || "Home"}`;
}

function homePath(facilityId) {
  return `/care-home?facility_id=${encodeURIComponent(facilityId)}`;
}

function Spinner() {
  return (
    <div className="flex justify-center py-16" role="status" aria-label="Loading">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}

function PracticeLink({ access }) {
  if (!access?.practice_access) return null;
  return <OverseerLinkCard to={PRACTICE_HOME_PATH} testId="overseer-practice-link">{PRACTICE_HOME_LABEL}</OverseerLinkCard>;
}

/** Portal open: the Today list for all of her homes. */
function OpenToday({ access }) {
  const [form, setForm] = useState(null); // { facilityId, home }
  const [rhythmKey, setRhythmKey] = useState(0); // bumped when a walkthrough is submitted, so the Tuesday ranking is read again
  // React Query so the phone's pull-to-refresh (MobileHome invalidates every query) reloads this list.
  const q = useQuery({
    queryKey: OVERSEER_TODAY_PHONE_KEY,
    queryFn: async () => {
      const r = await overseerToday(null);
      return r?.ok ? { data: r, error: "" } : { data: { homes: [], tasks: [] }, error: r?.error || NOT_AVAILABLE };
    },
    retry: false,
  });
  const load = () => q.refetch();
  const data = q.data?.data ?? null;
  const error = q.data?.error ?? "";

  if (form) {
    // Same as the desktop Today: the form is left by finishing it (onDone). No extra "back" button, because the
    // walkthrough's answers that have not reached the server are lost when the form closes.
    return <WalkthroughEntry facilityId={form.facilityId} isPractice={false} careHome={form.home} onDone={() => { setForm(null); setRhythmKey((k) => k + 1); load(); }} />;
  }
  if (!data) return <Spinner />;

  const homes = (data.homes || []).filter((h) => h && h.facility_id);
  const tasks = data.tasks || [];
  return (
    <div className="space-y-4">
      {/* Tuesday / Wednesday ranking. An ADDITION: draws nothing unless page_open.today_rhythm is "true" AND the ranking answered. The plain list below is always drawn. */}
      {/* Today's resident appointments at her homes. A list, not a task; draws nothing when there are none or the call fails. */}
      <TodayAppointmentsSection refreshKey={rhythmKey} />
      <TodayRhythmSection refreshKey={rhythmKey} />
      {/* Duties issued before their due day (walkthrough the Friday before, scorecards the day before). Draws nothing on any failure. */}
      <UpcomingDutiesSection refreshKey={rhythmKey} />
      <TrainingLiveSection onChanged={() => { setRhythmKey((k) => k + 1); load(); }} />
      {error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!error && homes.length === 0 && <p className="text-sm text-muted-foreground">No homes to show yet.</p>}

      {orderHomes(homes).map((h) => (
        <section key={h.facility_id} className={`rounded-xl border bg-card p-4 space-y-3 ${isCarriedOver(h) ? "border-amber-400" : "border-border"}`} data-testid="overseer-home-card" data-carried={isCarriedOver(h) ? "true" : "false"}>
          {isCarriedOver(h) && <p className="text-xs font-semibold text-amber-800" data-testid="carried-over">{carriedOverLabel(h)}</p>}
          <h2 className="text-base font-semibold text-foreground">{homeLabel(h)}</h2>
          <dl className="grid grid-cols-1 gap-1 text-sm">
            <div className="flex justify-between"><dt className="text-muted-foreground">This week's walkthrough</dt><dd className="font-medium">{walkthroughStatusLabel(h)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Open tasks</dt><dd className="font-medium">{h.open_tasks ?? 0}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Overdue</dt><dd className={`font-medium ${(h.overdue_tasks ?? 0) > 0 ? "text-red-600" : ""}`}>{h.overdue_tasks ?? 0}</dd></div>
          </dl>
          {walkthroughAction(h) && (
            <button
              type="button"
              onClick={() => setForm({ facilityId: h.facility_id, home: h })}
              className="w-full min-h-[48px] rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground active:opacity-90"
            >
              {walkthroughAction(h)}
            </button>
          )}
          <OverseerLinkCard to={homePath(h.facility_id)} testId="overseer-open-home">Open home</OverseerLinkCard>
        </section>
      ))}

      <PracticeLink access={access} />

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-foreground">Tasks</h2>
        {tasks.length === 0 && <p className="text-sm text-muted-foreground">No tasks right now.</p>}
        {tasks.map((t) => (
          <div key={t.id} className="rounded-xl border border-border bg-card p-3 text-sm space-y-1">
            <p className="font-medium text-foreground">{t.title}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="">{categoryLabel(t.category)}</Badge>
              {t.due_date && <span className="text-muted-foreground">Due {t.due_date}</span>}
              {t.urgent && <Badge variant="default" className="bg-red-600 text-white">Urgent</Badge>}
              {t.is_practice && <Badge variant="outline" className="">Practice</Badge>}
            </div>
          </div>
        ))}
        <OverseerLinkCard to="/tasks" testId="overseer-all-tasks">Open all tasks</OverseerLinkCard>
      </section>
    </div>
  );
}

export default function MobileOverseerToday() {
  const { loading, access } = useOverseerAccess();
  if (loading) return <Spinner />;

  if (!access || !access.portal_open) {
    const links = overseerHomeLinks(access);
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-border bg-card p-4 text-center space-y-2">
          <Clock className="mx-auto h-8 w-8 text-muted-foreground/50" />
          <p className="text-sm text-muted-foreground">{holdingMessage(access)}</p>
        </div>
        {links.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">You can fill in this week's Walkthrough now. It is saved as a draft until your portal opens.</p>
            {links.map((h) => <OverseerLinkCard key={h.facility_id} to={h.to} testId="overseer-home-link">{h.label}</OverseerLinkCard>)}
          </div>
        )}
        <PracticeLink access={access} />
      </div>
    );
  }

  return <OpenToday access={access} />;
}
