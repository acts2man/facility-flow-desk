import React from "react";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Check, Undo2, HandCoins, History } from "lucide-react";
import { REASON_PLAN_MISSED } from "@/lib/collectionsWorklist";
import { agingBucketBadgeClass, agingBucketLabel } from "@/lib/collectionsAging";
import WorklistRowDetail from "./WorklistRowDetail";

/**
 * WorklistRow — one `collections_worklist_item` row for one resident.
 *
 * The row says what the DATABASE said. `reason_detail` is printed verbatim —
 * "14 days past due", "Never contacted", "Hand-delivered - due in 3 days" —
 * because the sweep already worked out why this row is on today's list and
 * paraphrasing it on the client is how the two rules drifted apart last time.
 *
 * The collapsed row answers "should I pick this up, and how urgent is it";
 * expanding answers "what do I say". Nothing here navigates away.
 *
 * TWO CONTROLS, TWO MEANINGS
 *   Left checkbox  — SELECTION, for the bulk update. Only rows carrying a
 *                    collection case can be selected: the bulk dialog writes a
 *                    collection_effort, which needs a case.
 *   Right "Done"   — COMPLETION. Writes status='done' on this worklist row and
 *                    is what the progress bar counts. Reversible, because a
 *                    mis-click that could not be undone would strand the row.
 *
 * AGING BADGES ARE CONDITIONAL. `item.agesByDueDate` comes from the track's
 * `collections_cadence.age_by_due_date` — false for MasterCare, where a
 * 0-30/31-60/61-90 bucket is a category error. Read the flag, never the track.
 *
 * A CARRIED ROW SAYS SO QUIETLY, UNTIL IT SHOULDN'T
 * The morning carry-forward appends "(carried from Sep 01)" to `reason_detail`,
 * once per morning nobody worked it. That is provenance, not the reason, so the
 * reason badge prints `reasonDetailBase` and the trail rides beside it in muted
 * type. At CARRY_STALE_DAYS hops it stops being muted: three mornings asked and
 * not answered is something being skipped, and the row says so in amber.
 *
 * A MISSED ARRANGEMENT IS NOT A BROKEN PROMISE
 * The sweep files `plan_missed` in the broken_promise SECTION — an arrangement
 * going quiet ranks with a broken word — but it is a different event, and the
 * row says so: "Missed payment plan", never "broken promise". Nobody committed
 * to a payment on a date here; a standing arrangement did not happen this
 * month, which is a conversation rather than another dunning letter. The
 * promise line is suppressed on those rows for the same reason: an unrelated
 * broken PTP on the same case is not what this row is about.
 *
 * THE SECTION SETS THE ROW'S WEIGHT
 * A `broken_promise` row carries a red edge and prints the promise itself —
 * what was committed, by when, how long ago that was, and what (if anything)
 * has landed against it since. That is the one fact the collector needs before
 * dialling, and `reason_detail` is a sentence, not a figure they can read at a
 * glance. A `due_now` row carries an amber edge instead: past the due date but
 * inside the grace period, so it must not shout like an overdue one.
 */
function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d"); } catch { return String(v); }
}

const PRIORITY_BADGE = {
  low: "bg-gray-100 text-gray-700",
  medium: "bg-blue-100 text-blue-700",
  high: "bg-orange-100 text-orange-700",
  critical: "bg-red-100 text-red-700 font-bold",
};

/**
 * Past-due rows read red; pre-due and in-grace rows read amber.
 *
 * The ladder, loudest first: a broken promise is the strongest red on the page,
 * overdue is the ordinary red, `due_now` is a firm amber (past the date, still
 * in grace) and `due_soon` the softest (not due yet).
 */
function reasonBadgeClass(item) {
  // A missed arrangement is serious but it is not a broken word — amber, not
  // the strongest red on the page.
  if (item.reason === REASON_PLAN_MISSED) return "bg-amber-100 text-amber-900 border-amber-300 font-semibold";
  if (item.section === "broken_promise") return "bg-red-100 text-red-900 border-red-300 font-semibold";
  if (item.section === "overdue") return "bg-red-50 text-red-700 border-red-200";
  if (item.section === "due_now") return "bg-amber-100 text-amber-900 border-amber-300";
  if (item.section === "due_soon") return "bg-amber-50 text-amber-800 border-amber-200";
  return "bg-slate-50 text-slate-700 border-slate-200";
}

/** The row's left edge — the section's weight, carried down onto the row. */
function rowAccentClass(item) {
  if (item.reason === REASON_PLAN_MISSED) return "border-l-4 border-l-amber-500 bg-amber-50/40";
  if (item.section === "broken_promise") return "border-l-4 border-l-red-500 bg-red-50/40";
  if (item.section === "due_now") return "border-l-4 border-l-amber-400";
  return "";
}

const money2 = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The promise, on the collapsed row.
 *
 * Rendered only where there is an actual PromiseToPay record behind the row, so
 * the figures are the ones somebody committed to and not a client-side reading
 * of the sweep's sentence. Where the record is missing the row still explains
 * itself through `reason_detail`, which is always printed.
 */
function BrokenPromiseLine({ item }) {
  // Never on a missed-arrangement row: that row is about an arrangement, and a
  // separate broken PTP on the same case would read as the reason it is here.
  if (item.reason === REASON_PLAN_MISSED) return null;
  if (item.section !== "broken_promise" || !item.brokenPromise) return null;
  const late = item.promiseDaysLate;
  return (
    <p className="flex items-center gap-1.5 flex-wrap text-xs text-red-800 mt-1">
      <HandCoins className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span className="font-semibold">Promised {money2(item.promisedAmount)}</span>
      {item.promisedDate && <span>by {fmtDate(item.promisedDate)}</span>}
      {Number.isFinite(late) && late > 0 && (
        <span className="text-red-700">
          · {late} day{late === 1 ? "" : "s"} ago
        </span>
      )}
      <span className="text-red-700">
        ·{" "}
        {item.promiseReceived > 0
          ? `${money2(item.promiseReceived)} received since`
          : "nothing received"}
      </span>
    </p>
  );
}

/**
 * The carry trail, as provenance rather than reason.
 *
 * Below the stale threshold it is muted grey text that does not compete with
 * the reason badge. At or above it, it is an amber badge saying how many
 * mornings the row has been rolled forward — the point at which "still on the
 * list" stops being ordinary and starts being a thing nobody is doing.
 */
function CarriedNote({ item }) {
  if (!item.isCarried) return null;
  const days = item.carriedDays;
  const since = item.carriedFrom ? ` since ${item.carriedFrom}` : "";
  if (item.isStale) {
    return (
      <Badge
        className="text-[10px] border-0 bg-amber-100 text-amber-900 gap-1"
        title={`Rolled onto the list ${days} mornings running without being worked${
          item.carriedFrom ? `, starting ${item.carriedFrom}` : ""
        }.`}
      >
        <History className="w-3 h-3" aria-hidden="true" />
        Carried {days} days{since}
      </Badge>
    );
  }
  return (
    <span className="text-[10px] text-muted-foreground">
      carried from {item.carriedFrom}
      {days > 1 ? ` · ${days} days` : ""}
    </span>
  );
}

export default function WorklistRow({
  item,
  selected,
  expanded,
  onToggleSelect,
  onToggleExpand,
  onAction,
  onToggleDone,
  today,
}) {
  const done = item.isDone;
  const selectable = !!item.caseId;

  return (
    <div
      className={`border-b last:border-b-0 ${rowAccentClass(item)} ${
        selected ? "bg-primary/5" : ""
      } ${done ? "opacity-60" : ""}`}
    >
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="pt-0.5 shrink-0">
          <Checkbox
            checked={selected}
            disabled={!selectable}
            aria-label={`Select ${item.residentName}`}
            title={
              selectable
                ? undefined
                : "No open collection case behind this row — nothing for a bulk update to write to."
            }
            // Selection is owned by the parent (one Set for the whole list), so
            // the click event — not onCheckedChange — is the handler: it is the
            // only one carrying shiftKey, which is what makes range-select work.
            // Suppressing the default on a shift-mousedown stops the browser
            // painting a text selection across the rows being ranged over.
            onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
            onClick={(e) => { if (selectable) onToggleSelect(item.id, e); }}
            onCheckedChange={() => {}}
          />
        </div>

        <button
          type="button"
          onClick={() => onToggleExpand(item.id)}
          className="flex-1 min-w-0 text-left"
          aria-expanded={expanded}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 min-w-0">
              {expanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              )}
              <span className={`text-sm font-medium truncate ${done ? "line-through" : ""}`}>
                {item.residentName}
              </span>
              {item.payerName && (
                <span className="text-xs text-muted-foreground truncate hidden sm:inline">
                  · {item.payerName}
                </span>
              )}
            </span>
            <span className="text-sm font-semibold shrink-0">
              ${(item.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
            </span>
          </div>

          {/* What was promised, and when — the headline on a broken-promise row. */}
          <BrokenPromiseLine item={item} />

          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            {/* Why this row is here today — the sweep's own words, without the
                carry trail. The trail is rendered next, as provenance. */}
            {/* A missed arrangement names itself before its detail. The
                section heading says "Broken promise"; this row must not. */}
            {item.reason === REASON_PLAN_MISSED && (
              <Badge className="text-[10px] border-0 bg-amber-500 text-white gap-1">
                <HandCoins className="w-3 h-3" aria-hidden="true" />
                Missed payment plan
              </Badge>
            )}
            {(item.reasonDetailBase || item.reasonDetail) && (
              <Badge variant="outline" className={`text-[10px] ${reasonBadgeClass(item)}`}>
                {item.reasonDetailBase || item.reasonDetail}
              </Badge>
            )}

            {/* How long this has been asked and not answered. */}
            <CarriedNote item={item} />

            {/* Which ladder it came off, by its cadence label. */}
            <Badge variant="outline" className="text-[10px] bg-slate-50 text-slate-600 border-slate-200">
              {item.trackLabel}
            </Badge>

            {/* Aging only where the track is actually aged by due date. */}
            {item.agesByDueDate && item.agingBucket && (
              <Badge variant="outline" className={`text-[10px] ${agingBucketBadgeClass(item.agingBucket)}`}>
                {agingBucketLabel(item.agingBucket)}
              </Badge>
            )}
            {!item.agesByDueDate && (
              <span className="text-[10px] text-muted-foreground">
                {item.daysSinceLastContact === null
                  ? "never followed up"
                  : `${item.daysSinceLastContact}d since follow-up`}
              </span>
            )}

            {item.priority && item.priority !== "medium" && (
              <Badge className={`text-[10px] border-0 ${PRIORITY_BADGE[item.priority] || "bg-gray-100"}`}>
                {item.priority}
              </Badge>
            )}
            {/* A broken promise on a row that is NOT in the broken-promise
                section — an overdue case that also has one on file. On a
                broken_promise row the line above already says it, in figures. */}
            {item.brokenPTP && item.section !== "broken_promise" && item.reason !== REASON_PLAN_MISSED && (
              <Badge className="text-[10px] border-0 bg-red-100 text-red-700">Broken PTP</Badge>
            )}
            {!item.caseId && (
              <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-200">
                No open case
              </Badge>
            )}
          </div>

          <div className="flex items-center justify-between text-[11px] text-muted-foreground mt-0.5">
            <span className={item.lastAttemptDate || !item.caseId ? "" : "text-red-600 font-medium"}>
              {!item.caseId
                ? item.invoice?.number
                  ? `Invoice ${item.invoice.number}`
                  : "Invoice only"
                : item.lastAttemptDate
                  ? item.lastAttemptDate === today
                    ? "Contacted today"
                    : `Last contact ${fmtDate(item.lastAttemptDate)}`
                  : "Never contacted"}
            </span>
            {done && item.completedAt && <span>Done {fmtDate(item.completedAt)}</span>}
          </div>
        </button>

        {/* Completion — what the progress bar counts. */}
        <div className="pt-0.5 shrink-0">
          <Button
            size="sm"
            variant={done ? "ghost" : "outline"}
            className="h-7 text-xs"
            onClick={() => onToggleDone?.(item)}
            aria-pressed={done}
            title={done ? "Reopen this item" : "Mark this item done for today"}
          >
            {done ? (
              <><Undo2 className="w-3 h-3 mr-1.5" />Reopen</>
            ) : (
              <><Check className="w-3 h-3 mr-1.5" />Done</>
            )}
          </Button>
        </div>
      </div>

      {expanded && <WorklistRowDetail item={item} onAction={onAction} />}
    </div>
  );
}
