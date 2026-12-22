// Month view: whole Monday-to-Sunday weeks. A day shows up to three items (desktop) or coloured dots (phone); tapping the day
// number opens that day.
import { cn } from "@/lib/utils";
import { daysOf, dayOfMonth, itemStyle, personColor } from "@/lib/overseerCalendar";
import { ItemChip } from "@/components/calendar/CalendarTimeGrid";

const HEAD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default function CalendarMonthGrid({ from, to, month, byDate, today, compact = false, onDayClick, onItemClick, personIndexOf }) {
  const days = daysOf(from, to);
  const showPerson = typeof personIndexOf === "function";
  return (
    <div className="border rounded-lg bg-card overflow-hidden">
      <div className="grid grid-cols-7 border-b bg-muted/30">
        {HEAD.map((h) => <div key={h} className="text-center text-xs font-medium text-muted-foreground py-1.5">{compact ? h[0] : h}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d) => {
          const items = byDate[d] || [];
          const inMonth = d.slice(0, 7) === month;
          const isToday = d === today;
          return (
            <div key={d} className={cn("border-b border-r min-h-[4.5rem] p-1 min-w-0", !inMonth && "bg-muted/20", compact ? "min-h-[3.5rem]" : "md:min-h-[6.5rem]")}>
              <button type="button" onClick={() => onDayClick?.(d)}
                className={cn("text-xs font-medium rounded-full w-6 h-6 inline-flex items-center justify-center hover:bg-muted",
                  isToday && "bg-primary text-primary-foreground hover:bg-primary", !inMonth && !isToday && "text-muted-foreground")}
                aria-label={`Open ${d}`}>
                {dayOfMonth(d)}
              </button>
              {compact ? (
                <button type="button" onClick={() => onDayClick?.(d)} className="flex flex-wrap gap-0.5 mt-0.5 w-full" aria-label={`${items.length} items`}>
                  {items.slice(0, 6).map((it) => (
                    <span key={it.id} className={cn("w-1.5 h-1.5 rounded-full", showPerson ? personColor(personIndexOf(it.user_id)) : itemStyle(it).dot)} />
                  ))}
                  {items.length > 6 && <span className="text-[9px] leading-none text-muted-foreground">+{items.length - 6}</span>}
                </button>
              ) : (
                <div className="space-y-0.5 mt-0.5">
                  {items.slice(0, 3).map((it) => (
                    <ItemChip key={it.id} item={it} onClick={onItemClick}
                      person={showPerson && it.user_id} personIndex={showPerson ? personIndexOf(it.user_id) : 0} />
                  ))}
                  {items.length > 3 && (
                    <button type="button" onClick={() => onDayClick?.(d)} className="text-[11px] text-primary hover:underline">
                      {items.length - 3} more
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
