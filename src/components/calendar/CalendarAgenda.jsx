// A list by day (the phone's Week view, and Leadership's Team day on a phone). Each row shows the time, the title, the home
// and Kristine's tag (Auto-logged / Manual / Reminder / Assigned).
import { cn } from "@/lib/utils";
import { formatDateLong, itemStyle, itemTimeLabel, itemTag, homeText, personColor } from "@/lib/overseerCalendar";

export function AgendaRow({ item, onClick, personName, personIndex }) {
  const st = itemStyle(item);
  return (
    <button type="button" onClick={() => onClick?.(item)}
      className={cn("w-full text-left rounded-md border-l-4 px-3 py-2 flex items-start gap-3 hover:shadow-sm", st.block)}>
      <div className="w-20 shrink-0 text-xs font-medium pt-0.5">{itemTimeLabel(item)}</div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold truncate">{item.title}</div>
        <div className="text-xs opacity-80 truncate">
          {[personName, homeText(item.home), item.resident_name && item.source !== "appointment" ? item.resident_name : null].filter(Boolean).join(" · ")}
        </div>
      </div>
      <div className="shrink-0 flex flex-col items-end gap-1">
        <span className="text-[10px] uppercase tracking-wide font-semibold opacity-70">{itemTag(item)}</span>
        {personName && <span className={cn("w-2 h-2 rounded-full", personColor(personIndex))} />}
      </div>
    </button>
  );
}

/** @param groups [{ key, label, items }] */
export default function CalendarAgenda({ groups, today, onItemClick, personNameOf, personIndexOf, emptyText = "Nothing on the calendar." }) {
  const any = groups.some((g) => g.items.length > 0);
  if (!any) return <div className="text-sm text-muted-foreground py-8 text-center border rounded-lg bg-card">{emptyText}</div>;
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.key}>
          <h3 className={cn("text-sm font-semibold mb-1.5", g.key === today && "text-primary")}>
            {g.label || formatDateLong(g.key)}{g.key === today ? " · Today" : ""}
          </h3>
          {g.items.length === 0 ? (
            <div className="text-xs text-muted-foreground pl-1">Nothing planned.</div>
          ) : (
            <div className="space-y-1.5">
              {g.items.map((it) => (
                <AgendaRow key={`${g.key}-${it.id}`} item={it} onClick={onItemClick}
                  personName={personNameOf ? personNameOf(it.user_id) : null}
                  personIndex={personIndexOf ? personIndexOf(it.user_id) : 0} />
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
