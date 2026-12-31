// "Appointments today" on the overseer's My Today list: today's resident appointments at her homes, as a list. Not a task (the
// day-before and day-after tasks are made as before). An ADDITION above her list of homes: if a call fails it draws nothing, and
// the rest of the Today screen is exactly what it was.
// Props: facilityId (only that home's appointments; null = all of her homes), refreshKey, fetcher (tests).
import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as calendarApi from "@/lib/calendarApi";
import { overseerCanOpen } from "@/lib/overseerRoutes";
import { todayLA } from "@/lib/dateLA";
import {
  APPOINTMENTS_HEADING, todaysAppointments, appointmentTimeLine, appointmentHomeLine, appointmentWhatLine, appointmentStatusLabel,
} from "@/lib/todayAppointments";

export function TodayAppointmentsView({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <section className="space-y-2" data-testid="today-appointments">
      <h3 className="font-semibold text-sm">{APPOINTMENTS_HEADING}</h3>
      {items.map((it) => {
        const status = appointmentStatusLabel(it);
        const what = appointmentWhatLine(it);
        const body = (
          <>
            <span className="block text-sm font-medium">
              {appointmentTimeLine(it)} - {it.resident_name || "Resident"}
              {status && <span className="ml-2 text-xs text-muted-foreground">{status}</span>}
            </span>
            <span className="block text-xs text-muted-foreground">{[appointmentHomeLine(it), what].filter(Boolean).join(" · ")}</span>
          </>
        );
        const cls = "block rounded-xl border border-teal-300 bg-teal-50 px-4 py-2 min-h-[48px]";
        return it.link && overseerCanOpen(it.link)
          ? <Link key={it.id} to={it.link} data-testid="today-appointment" className={`${cls} active:bg-teal-100`}>{body}</Link>
          : <div key={it.id} data-testid="today-appointment" className={cls}>{body}</div>;
      })}
    </section>
  );
}

async function readToday() {
  const people = await calendarApi.calendarPeople();
  const me = people?.me;
  if (!me) return { items: [] };
  const today = people?.today || todayLA();
  return calendarApi.calendarRead(today, today, [me]);
}

export default function TodayAppointmentsSection({ facilityId = null, refreshKey = 0, fetcher = null }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => (fetcher ? fetcher() : readToday()))
      .then((r) => { if (live) setItems(todaysAppointments(r, { facilityId })); })
      .catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [refreshKey, fetcher, facilityId]);
  return <TodayAppointmentsView items={items} />;
}
