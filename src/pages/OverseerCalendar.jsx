// Overseer calendar (/my-calendar). A view of the CRM, not a second store: walkthrough visits, duties, tasks, resident
// appointments, birthdays, licensing visits, time off and cover are read live by calendar_read(); only the activities people
// add here (trainings, resident visits, doctor calls, meetings, purchasing, admin work) are stored, in calendar_entry.
// An overseer sees her own calendar and the ones shared with her; Leadership sees every overseer (Team) or one at a time.
// Day / Week / Month with Today and back / forward, like Google's calendar.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CalendarOff, ChevronLeft, ChevronRight, Loader2, Plus, Share2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToast } from "@/components/ui/use-toast";
import { useCalendarOpen } from "@/hooks/useCalendarOpen";
import { NOTE_TYPE_MATRIX } from "@/lib/permissions";
import { todayLA } from "@/lib/dateLA";
import {
  VIEWS, rangeFor, stepAnchor, titleFor, itemsByDate, daysOf, weekdayShort, dayOfMonth, workWeek, formatDateShort,
  pacificTime, minutesOf, formFromEntry, visitNoteText, visitNoteType, personColor, initials, formatTime,
  isCalendarExec, EXEC_VIEWS, GROUP_LABELS,
} from "@/lib/overseerCalendar";
import { calendarPeople, calendarRead, addVisitNote, calendarEntryRespond } from "@/lib/calendarApi";
import CalendarTimeGrid from "@/components/calendar/CalendarTimeGrid";
import CalendarMonthGrid from "@/components/calendar/CalendarMonthGrid";
import CalendarAgenda from "@/components/calendar/CalendarAgenda";
import CalendarItemDialog from "@/components/calendar/CalendarItemDialog";
import AddActivityDialog from "@/components/calendar/AddActivityDialog";
import ResidentNotePrompt from "@/components/calendar/ResidentNotePrompt";
import BlockOutDialog from "@/components/calendar/BlockOutDialog";
import ShareCalendarDialog from "@/components/calendar/ShareCalendarDialog";
import PhoneNotificationsCard from "@/components/calendar/PhoneNotificationsCard";
import { dateFromSearch } from "@/lib/calendarPush";

const VIEW_LABEL = { day: "Day", week: "Week", month: "Month" };
const TEAM = "__team__";
const GROUP_PREFIX = "group:"; // an executive picks a whole group: group:overseer, group:placement, group:office
const MAX_PEOPLE = 20;

function emptyForm(date, start = "09:00") {
  const [h, m] = start.split(":").map(Number);
  const endH = Math.min(h + 1, 23);
  return {
    kind: "resident_visit", title: "Resident visit", facilityId: "", residentId: "",
    date, start, end: `${String(endH).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`, notes: "",
    otherReason: "", locationType: "", locationName: "", locationAddress: "", locationFacilityId: "",
  };
}

export default function OverseerCalendar() {
  const { actualFunctionalRole, actualUser, isReadOnly } = useAuth();
  const { open: calendarOpen, loading: switchLoading } = useCalendarOpen();
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [view, setView] = useState(isMobile ? "day" : "week");
  // a notification opens /my-calendar?date=YYYY-MM-DD on that day
  const [anchor, setAnchor] = useState(() => (typeof window !== "undefined" && dateFromSearch(window.location.search)) || todayLA());
  const [focus, setFocus] = useState(TEAM); // Leadership: TEAM, one overseer's user id, or her own id ("Mine")
  const [shownShared, setShownShared] = useState([]); // an overseer: shared calendars she turned on
  const [openItem, setOpenItem] = useState(null);
  const [addState, setAddState] = useState(null); // { initial, entryId, defaultPeople }
  const [notePrompt, setNotePrompt] = useState(null); // { entryId, residentId, residentName, text }
  const [shareOpen, setShareOpen] = useState(false);
  const [blockState, setBlockState] = useState(null); // { initial } while the block-out dialog is open

  const peopleQ = useQuery({ queryKey: ["calendar-people"], queryFn: calendarPeople, enabled: calendarOpen, staleTime: 60_000 });
  const me = peopleQ.data?.me;
  const isLeadership = !!peopleQ.data?.is_leadership;
  const people = useMemo(() => peopleQ.data?.people || [], [peopleQ.data]);
  const isExec = isCalendarExec(actualFunctionalRole);
  // Leadership (not executives) keeps seeing overseers only; an executive sees every group and picks the view.
  const overseers = useMemo(
    () => people.filter((p) => (isExec ? ["overseer", "placement", "office"].includes(p.group) : p.role === "home_overseer")),
    [people, isExec],
  );
  const groupOf = focus.startsWith(GROUP_PREFIX) ? focus.slice(GROUP_PREFIX.length) : null;
  const scopePeople = useMemo(() => (groupOf ? overseers.filter((p) => p.group === groupOf) : overseers), [overseers, groupOf]);
  const shared = useMemo(() => people.filter((p) => p.relation === "shared"), [people]);

  const ids = useMemo(() => {
    if (!me) return [];
    if (isLeadership) {
      if (focus === TEAM || groupOf) return scopePeople.slice(0, MAX_PEOPLE).map((p) => p.user_id);
      return [focus];
    }
    return [me, ...shownShared.filter((id) => shared.some((p) => p.user_id === id))].slice(0, MAX_PEOPLE);
  }, [me, isLeadership, focus, groupOf, scopePeople, shownShared, shared]);

  const { from, to } = rangeFor(view, anchor);
  const readQ = useQuery({
    queryKey: ["calendar-read", from, to, ids],
    queryFn: () => calendarRead(from, to, ids),
    enabled: calendarOpen && ids.length > 0,
    keepPreviousData: true,
    staleTime: 30_000,
    refetchInterval: 120_000,
  });
  const today = readQ.data?.today || peopleQ.data?.today || todayLA();
  const nowMinutes = readQ.data?.now ? minutesOf(pacificTime(readQ.data.now)) : null;
  const items = useMemo(() => readQ.data?.items || [], [readQ.data]);
  const byDate = useMemo(() => itemsByDate(items, from, to), [items, from, to]);
  const readPeople = readQ.data?.people || [];
  const personIndex = useMemo(() => {
    const m = new Map(); ids.forEach((id, i) => m.set(id, i)); return m;
  }, [ids]);
  const nameOf = (uid) => readPeople.find((p) => p.user_id === uid)?.name || people.find((p) => p.user_id === uid)?.name || "";
  const multi = ids.length > 1;
  const personIndexOf = multi ? (uid) => personIndex.get(uid) ?? 0 : undefined;

  const refresh = () => { qc.invalidateQueries({ queryKey: ["calendar-read"] }); qc.invalidateQueries({ queryKey: ["calendar-people"] }); };
  const requests = peopleQ.data?.requests || [];
  const [answering, setAnswering] = useState(null);
  const answer = async (entryId, accept) => {
    setAnswering(entryId + (accept ? ":y" : ":n"));
    try {
      await calendarEntryRespond(entryId, accept);
      toast({ title: accept ? "Accepted. It is on your calendar." : "Declined" });
      refresh();
    } catch (e) {
      toast({ title: "That did not work", description: e.message, variant: "destructive" });
    } finally {
      setAnswering(null);
    }
  };

  if (switchLoading) {
    return <div className="p-8 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>;
  }
  if (!calendarOpen) {
    return (
      <div className="p-6 max-w-lg mx-auto text-center space-y-2">
        <CalendarDays className="w-10 h-10 mx-auto text-muted-foreground" />
        <h1 className="text-lg font-semibold">Your calendar is not turned on yet</h1>
        <p className="text-sm text-muted-foreground">Leadership will let you know when it is ready.</p>
      </div>
    );
  }

  const canWrite = !isReadOnly && !!me;
  const startAdd = (date = anchor, minutes = null, forUser = null) => {
    if (!canWrite) return;
    const start = minutes != null ? `${String(Math.floor(minutes / 60)).padStart(2, "0")}:00` : "09:00";
    const defaultPeople = isLeadership ? (forUser ? [forUser] : focus !== TEAM && !groupOf ? [focus] : [me]) : [];
    setAddState({ initial: emptyForm(date < today ? today : date, start), entryId: null, defaultPeople });
  };
  const startEdit = (item) => {
    setOpenItem(null);
    const asked = (item.people || []).filter((p) => p.invited);
    setAddState({
      initial: { ...formFromEntry(item), home: item.home }, entryId: item.entry_id, defaultPeople: [],
      initialInvites: asked.filter((p) => p.response === "invited" || p.response === "accepted").map((p) => p.user_id),
      declinedInvites: asked.filter((p) => p.response === "declined"),
    });
  };
  const noteType = visitNoteType(NOTE_TYPE_MATRIX[actualFunctionalRole]);
  const askNote = ({ entryId, residentId, residentName, whoIds, date, start }) => {
    if (!noteType || !residentId) return;
    const who = whoIds.map(nameOf).filter(Boolean).join(" and ");
    setNotePrompt({ entryId, residentId, residentName, text: visitNoteText({ who, residentName, date, start }) });
  };

  const onSaved = ({ result, form, peopleIds, residentName }) => {
    const wasNew = !addState?.entryId;
    setAddState(null);
    refresh();
    const asked = Number(result?.invited) || 0;
    toast({
      title: wasNew ? "Added to the calendar" : "Saved",
      description: asked ? `${asked} ${asked === 1 ? "person was" : "people were"} asked to join.` : undefined,
    });
    if (wasNew && form.kind === "resident_visit" && result?.resident_id) {
      askNote({
        entryId: result.entry_id, residentId: result.resident_id, residentName: result.resident_name || residentName,
        whoIds: peopleIds, date: form.date, start: form.start,
      });
    }
  };

  // ── layout pieces ────────────────────────────────────────────────────────────────────────────────────────────────
  const days = daysOf(from, to);
  let body = null;
  if (view === "month") {
    body = (
      <CalendarMonthGrid from={from} to={to} month={anchor.slice(0, 7)} byDate={byDate} today={today} compact={isMobile}
        onDayClick={(d) => { setAnchor(d); setView("day"); }} onItemClick={setOpenItem} personIndexOf={personIndexOf} />
    );
  } else if (view === "day" && multi) {
    // Team day: one column per person (phone: a list grouped by person).
    const dayItems = byDate[anchor] || [];
    const cols = ids.map((uid) => ({
      key: uid, label: nameOf(uid) || "Overseer", isToday: anchor === today,
      extra: (() => { const n = readPeople.find((p) => p.user_id === uid)?.overdue_tasks || 0; return n ? `${n} overdue task${n === 1 ? "" : "s"}` : null; })(),
      items: dayItems.filter((it) => it.user_id === uid || !it.user_id),
    }));
    body = isMobile ? (
      <CalendarAgenda today={today} onItemClick={setOpenItem}
        groups={cols.map((c) => ({ key: c.key, label: c.label, items: c.items }))} />
    ) : (
      <CalendarTimeGrid columns={cols} nowMinutes={nowMinutes} onItemClick={setOpenItem}
        onSlotClick={(c, m) => startAdd(anchor, m, c.key)} />
    );
  } else if (view === "day") {
    body = (
      <CalendarTimeGrid
        columns={[{ key: anchor, label: weekdayShort(anchor), sublabel: dayOfMonth(anchor), isToday: anchor === today, items: byDate[anchor] || [] }]}
        nowMinutes={nowMinutes} onItemClick={setOpenItem} onSlotClick={(_c, m) => startAdd(anchor, m)} showHeader={false} />
    );
  } else if (isMobile) {
    body = (
      <CalendarAgenda today={today} onItemClick={setOpenItem} personNameOf={multi ? nameOf : null} personIndexOf={personIndexOf}
        groups={days.map((d) => ({ key: d, items: byDate[d] || [] }))} />
    );
  } else {
    body = (
      <CalendarTimeGrid nowMinutes={nowMinutes} onItemClick={setOpenItem} personIndexOf={personIndexOf}
        onSlotClick={(c, m) => startAdd(c.key, m)}
        columns={days.map((d) => ({ key: d, label: weekdayShort(d), sublabel: dayOfMonth(d), isToday: d === today, items: byDate[d] || [] }))} />
    );
  }

  return (
    <div className="p-3 md:p-6 space-y-3 max-w-[1400px] mx-auto">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold mr-2 flex items-center gap-2">
          <CalendarDays className="w-5 h-5" />{isExec ? "Calendar" : isLeadership ? "Overseer Calendar" : "My Calendar"}
        </h1>
        <Button variant="outline" size="sm" onClick={() => setAnchor(today)}>Today</Button>
        <div className="flex">
          <Button variant="ghost" size="icon" aria-label="Back" onClick={() => setAnchor(stepAnchor(view, anchor, -1))}><ChevronLeft className="w-4 h-4" /></Button>
          <Button variant="ghost" size="icon" aria-label="Forward" onClick={() => setAnchor(stepAnchor(view, anchor, 1))}><ChevronRight className="w-4 h-4" /></Button>
        </div>
        <div className="font-medium text-sm md:text-base">{titleFor(view, anchor)}</div>
        {readQ.isFetching && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
        <div className="ml-auto flex items-center gap-2">
          <div className="inline-flex rounded-md border p-0.5" role="tablist" aria-label="View">
            {VIEWS.map((v) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
                className={cn("px-3 py-1 text-sm rounded", view === v ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                {VIEW_LABEL[v]}
              </button>
            ))}
          </div>
          {canWrite && <Button size="sm" onClick={() => startAdd(anchor)}><Plus className="w-4 h-4 mr-1" />Add</Button>}
          {canWrite && (
            <Button size="sm" variant="outline" onClick={() => setBlockState({ initial: null })}><CalendarOff className="w-4 h-4 mr-1" />Block out</Button>
          )}
          {canWrite && !isLeadership && (
            <Button size="sm" variant="outline" onClick={() => setShareOpen(true)}><Share2 className="w-4 h-4 mr-1" />Share</Button>
          )}
        </div>
      </div>

      {isReadOnly && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
          While you view as someone else, this page still shows what your own login can see, and nothing can be added or changed.
        </p>
      )}

      {!isReadOnly && calendarOpen && <PhoneNotificationsCard />}

      {/* Requests to join someone's activity, waiting for her answer */}
      {requests.length > 0 && !isReadOnly && (
        <div className="rounded-lg border border-sky-300 bg-sky-50 p-3 space-y-2" data-testid="calendar-requests">
          <div className="text-sm font-semibold">{requests.length === 1 ? "1 request to join" : `${requests.length} requests to join`}</div>
          <ul className="space-y-1.5">
            {requests.map((r) => (
              <li key={r.entry_id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{r.title}</span>
                  <span className="text-muted-foreground"> · {formatDateShort(r.date)} {r.starts_at ? formatTime(pacificTime(r.starts_at)) : ""}</span>
                  {(r.location_name || r.location_address) && <span className="text-muted-foreground"> · {r.location_name || r.location_address}</span>}
                  {r.from_name && <span className="text-muted-foreground"> · from {r.from_name}</span>}
                </span>
                <Button size="sm" disabled={!!answering} onClick={() => answer(r.entry_id, true)}>
                  {answering === `${r.entry_id}:y` && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Accept
                </Button>
                <Button size="sm" variant="outline" disabled={!!answering} onClick={() => answer(r.entry_id, false)}>
                  {answering === `${r.entry_id}:n` && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Decline
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Whose calendar */}
      {isLeadership && overseers.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Users className="w-4 h-4 text-muted-foreground" />
          <button type="button" onClick={() => setFocus(TEAM)}
            className={cn("px-2.5 py-1 rounded-full text-sm border", focus === TEAM ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")}>
            Everyone
          </button>
          {me && (
            <button type="button" onClick={() => setFocus(me)}
              className={cn("px-2.5 py-1 rounded-full text-sm border", focus === me ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")}>
              Mine
            </button>
          )}
          {isExec && EXEC_VIEWS.filter((v) => v.id !== "all").map((v) => (
            <button key={v.id} type="button" onClick={() => setFocus(GROUP_PREFIX + v.id)}
              className={cn("px-2.5 py-1 rounded-full text-sm border", groupOf === v.id ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")}>
              {v.label}
            </button>
          ))}
          {scopePeople.map((p, i) => (
            <button key={p.user_id} type="button" onClick={() => setFocus(p.user_id)}
              className={cn("px-2.5 py-1 rounded-full text-sm border inline-flex items-center gap-1.5",
                focus === p.user_id ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")}>
              <span className={cn("w-2 h-2 rounded-full", personColor(i))} />{p.name}{isExec && !groupOf && p.group ? <span className="text-xs opacity-70">{GROUP_LABELS[p.group] ? ` · ${GROUP_LABELS[p.group]}` : ""}</span> : null}
            </button>
          ))}
        </div>
      )}
      {!isLeadership && shared.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="text-muted-foreground">Also show:</span>
          {shared.map((p) => {
            const on = shownShared.includes(p.user_id);
            return (
              <button key={p.user_id} type="button"
                onClick={() => setShownShared((s) => (on ? s.filter((x) => x !== p.user_id) : [...s, p.user_id]))}
                className={cn("px-2.5 py-1 rounded-full border inline-flex items-center gap-1.5", on ? "bg-muted font-medium" : "hover:bg-muted")}>
                <span className="w-5 h-5 rounded-full bg-slate-200 text-[10px] inline-flex items-center justify-center">{initials(p.name)}</span>
                {p.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Kristine's Mon-Fri strip */}
      {view === "day" && (
        <div className="grid grid-cols-5 gap-1">
          {workWeek(anchor).map((d) => (
            <button key={d} type="button" onClick={() => setAnchor(d)}
              className={cn("rounded-md border py-1.5 text-center", d === anchor ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted",
                d === today && d !== anchor && "border-primary text-primary")}>
              <div className="text-[11px]">{weekdayShort(d)}</div>
              <div className="text-sm font-semibold">{dayOfMonth(d)}</div>
              <div className="text-[10px] opacity-80">{(byDate[d] || []).length ? `${(byDate[d] || []).length}` : ""}</div>
            </button>
          ))}
        </div>
      )}

      {peopleQ.isError || readQ.isError ? (
        <div className="text-sm text-red-600 border border-red-200 bg-red-50 rounded p-3" role="alert">
          {(peopleQ.error || readQ.error)?.message || "The calendar could not be loaded."}
          <Button variant="link" size="sm" onClick={() => { peopleQ.refetch(); readQ.refetch(); }}>Try again</Button>
        </div>
      ) : peopleQ.isLoading || (readQ.isLoading && !readQ.data) ? (
        <div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
      ) : (
        body
      )}

      <p className="text-xs text-muted-foreground">
        Walkthroughs, duties, tasks, appointments, birthdays and licensing visits come from the CRM by themselves. Updated {readQ.data ? formatDateShort(today) : ""}.
      </p>

      <CalendarItemDialog
        item={openItem} open={!!openItem} onOpenChange={(v) => { if (!v) setOpenItem(null); }}
        me={me} today={today} personName={multi && openItem ? nameOf(openItem.user_id) : null}
        onChanged={refresh} onEdit={canWrite ? startEdit : undefined}
        onEditBlock={canWrite ? (it) => { setOpenItem(null); setBlockState({ initial: it }); } : undefined}
        onAddNote={canWrite && noteType ? (item) => {
          setOpenItem(null);
          askNote({ entryId: item.entry_id, residentId: item.resident_id, residentName: item.resident_name,
            whoIds: (item.people || []).map((p) => p.user_id).filter(Boolean).length ? item.people.map((p) => p.user_id) : [item.user_id],
            date: item.date, start: pacificTime(item.starts_at) || "09:00" });
        } : undefined}
      />
      {addState && (
        <AddActivityDialog open={!!addState} onOpenChange={(v) => { if (!v) setAddState(null); }}
          initial={addState.initial} entryId={addState.entryId} people={people} me={me}
          isLeadership={isLeadership} defaultPeople={addState.defaultPeople} initialInvites={addState.initialInvites || []}
          declinedInvites={addState.declinedInvites || []} onSaved={onSaved} />
      )}
      <ResidentNotePrompt
        open={!!notePrompt} residentName={notePrompt?.residentName} text={notePrompt?.text}
        onCancel={() => setNotePrompt(null)}
        onConfirm={async (body) => {
          await addVisitNote({
            entryId: notePrompt.entryId, residentId: notePrompt.residentId, body, noteType,
            authorId: actualUser?.id, authorRole: actualFunctionalRole,
          });
          setNotePrompt(null);
          refresh();
          toast({ title: `Note added to ${notePrompt.residentName || "the resident"}'s account` });
        }}
      />
      {blockState && (
        <BlockOutDialog open={!!blockState} onOpenChange={(v) => { if (!v) setBlockState(null); }} today={today}
          initial={blockState.initial} onSaved={() => { refresh(); toast({ title: "Blocked out" }); }} />
      )}
      <ShareCalendarDialog open={shareOpen} onOpenChange={setShareOpen} />
    </div>
  );
}
