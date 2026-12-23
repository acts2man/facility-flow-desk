// The time grid behind Day and Week (and Leadership's side-by-side Team day). One column per day, or per overseer.
// All-day items sit in a row above the hours; timed items are placed by their Pacific start and end, side by side when they
// overlap (layoutTimed). Tapping an empty hour asks the page to add an activity there.
import { cn } from "@/lib/utils";
import {
  layoutTimed, gridHours, itemStyle, itemTimeLabel, itemSlot, formatHour, homeText, personColor,
} from "@/lib/overseerCalendar";

const HOUR_PX = 52;

export function ItemChip({ item, onClick, person, personIndex, className }) {
  const st = itemStyle(item);
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick?.(item); }}
      className={cn("w-full text-left rounded border-l-4 px-1.5 py-0.5 text-[11px] leading-tight truncate", st.block, className)}
      title={item.title}
    >
      {person && <span className={cn("inline-block w-2 h-2 rounded-full mr-1 align-middle", personColor(personIndex))} />}
      {item.title}{item.home?.home_number && !String(item.title).includes(`#${item.home.home_number}`) ? ` · #${item.home.home_number}` : ""}
    </button>
  );
}

function Block({ x, onClick, hoursFirst, showPerson, personIndex }) {
  const item = x.item;
  const st = itemStyle(item);
  const top = ((x.start - hoursFirst * 60) / 60) * HOUR_PX;
  const height = Math.max(20, ((x.end - x.start) / 60) * HOUR_PX - 2);
  const width = 100 / x.cols;
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick?.(item); }}
      className={cn("absolute rounded-md border-l-4 px-1.5 py-1 text-left overflow-hidden shadow-sm hover:shadow focus:outline-none focus:ring-2 focus:ring-primary", st.block)}
      style={{ top, height, left: `calc(${x.col * width}% + 2px)`, width: `calc(${width}% - 4px)` }}
      title={`${item.title} · ${itemTimeLabel(item)}`}
    >
      <div className="text-[12px] font-semibold leading-tight truncate">
        {showPerson && <span className={cn("inline-block w-2 h-2 rounded-full mr-1", personColor(personIndex))} />}
        {item.title}
      </div>
      {height > 30 && <div className="text-[11px] opacity-80 truncate">{itemTimeLabel(item)}</div>}
      {height > 46 && item.home?.facility_id && <div className="text-[11px] opacity-80 truncate">{homeText(item.home)}</div>}
      {item.in_progress && <div className="text-[10px] font-semibold uppercase tracking-wide">In progress</div>}
    </button>
  );
}

/**
 * @param columns [{ key, label, sublabel, isToday, items }]
 * @param nowMinutes  minutes since midnight (Pacific) for today's red line, or null
 * @param personIndexOf (userId) -> number, when items from several people share a column (Team week)
 */
export default function CalendarTimeGrid({ columns, nowMinutes = null, onItemClick, onSlotClick, personIndexOf, showHeader = true }) {
  const allItems = columns.flatMap((c) => c.items || []);
  const { first, last } = gridHours(allItems);
  const hours = [];
  for (let h = first; h < last; h += 1) hours.push(h);
  const showPerson = typeof personIndexOf === "function";
  const allDay = columns.map((c) => (c.items || []).filter((it) => !itemSlot(it).timed));
  const hasAllDay = allDay.some((a) => a.length > 0);

  return (
    <div className="border rounded-lg bg-card overflow-hidden">
      {showHeader && (
        <div className="grid border-b bg-muted/30" style={{ gridTemplateColumns: `3.25rem repeat(${columns.length}, minmax(0, 1fr))` }}>
          <div />
          {columns.map((c) => (
            <div key={c.key} className="px-2 py-1.5 text-center border-l">
              <div className={cn("text-xs font-medium", c.isToday ? "text-primary" : "text-muted-foreground")}>{c.label}</div>
              {c.sublabel && (
                <div className={cn("text-lg font-semibold leading-none mt-0.5", c.isToday && "inline-flex items-center justify-center w-8 h-8 rounded-full bg-primary text-primary-foreground text-base")}>
                  {c.sublabel}
                </div>
              )}
              {c.extra && <div className="text-[11px] text-muted-foreground mt-0.5">{c.extra}</div>}
            </div>
          ))}
        </div>
      )}
      {hasAllDay && (
        <div className="grid border-b" style={{ gridTemplateColumns: `3.25rem repeat(${columns.length}, minmax(0, 1fr))` }}>
          <div className="text-[10px] text-muted-foreground px-1 py-1 text-right">All day</div>
          {columns.map((c, i) => (
            <div key={c.key} className="border-l p-1 space-y-0.5 min-w-0">
              {allDay[i].map((it) => (
                <ItemChip key={`${c.key}-${it.id}`} item={it} onClick={onItemClick}
                  person={showPerson && it.user_id} personIndex={showPerson ? personIndexOf(it.user_id) : 0} />
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="overflow-y-auto" style={{ maxHeight: "70vh" }}>
        <div className="grid relative" style={{ gridTemplateColumns: `3.25rem repeat(${columns.length}, minmax(0, 1fr))` }}>
          <div>
            {hours.map((h) => (
              <div key={h} className="text-[10px] text-muted-foreground text-right pr-1 -mt-1.5" style={{ height: HOUR_PX }}>
                {h === first ? "" : formatHour(h)}
              </div>
            ))}
          </div>
          {columns.map((c) => {
            const laid = layoutTimed(c.items || []);
            return (
              <div key={c.key} className={cn("relative border-l", c.isToday && "bg-primary/[0.03]")} style={{ height: hours.length * HOUR_PX }}>
                {hours.map((h) => (
                  <button
                    type="button"
                    key={h}
                    aria-label={`Add at ${formatHour(h)}`}
                    className="block w-full border-t border-dashed border-border/60 hover:bg-muted/40"
                    style={{ height: HOUR_PX }}
                    onClick={() => onSlotClick?.(c, h * 60)}
                  />
                ))}
                {laid.map((x) => (
                  <Block key={x.item.id} x={x} onClick={onItemClick} hoursFirst={first}
                    showPerson={showPerson} personIndex={showPerson ? personIndexOf(x.item.user_id) : 0} />
                ))}
                {c.isToday && nowMinutes != null && nowMinutes >= first * 60 && nowMinutes <= last * 60 && (
                  <div className="absolute left-0 right-0 h-0.5 bg-red-500 pointer-events-none" style={{ top: ((nowMinutes - first * 60) / 60) * HOUR_PX }}>
                    <div className="absolute -left-1 -top-1 w-2.5 h-2.5 rounded-full bg-red-500" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

