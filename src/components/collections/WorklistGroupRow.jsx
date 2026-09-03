import React from "react";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ChevronDown, ChevronRight, Mail, MailX, Check, Undo2, AlertTriangle, Globe, Users, History,
} from "lucide-react";
import { CHANNEL_NONE, CHANNEL_PORTAL } from "@/lib/collectionsGroups";
import WorklistRow from "./WorklistRow";

/**
 * WorklistGroupRow — one RECIPIENT of today's collections work.
 *
 * A group is one conversation. `get_collections_worklist_groups()` decides who
 * is in it: by billing email where one resolves (deliberately across LLC
 * boundaries — one inbox is one conversation), by payer where none does. The
 * parent row is the recipient; expanding it reveals the same per-case rows the
 * flat list renders, with the same inline detail and the same actions.
 *
 * A ONE-ITEM GROUP IS NOT A GROUP. It renders as a plain row, because wrapping
 * a single case in a collapsible header with a count of 1 is chrome, not
 * information. An unreachable-recipient warning still rides along underneath it,
 * since that is money nobody can reach either way.
 *
 * A MISSING EMAIL IS A WARNING. A PORTAL IS NOT.
 * The warning is driven by `contact_channel`, never by `has_email`:
 *
 *   'email'  — an address resolved. Nothing to say.
 *   'portal' — the payer submits through a portal (Kaiser, ILS, ASC, CalAIM).
 *              There is no billing email BY DESIGN, so there is nothing wrong
 *              and no warning is shown. Warning about it anyway is noise, and
 *              noise is how people learn to scroll past warnings that matter.
 *   'none'   — nobody knows how to reach this recipient. Real money, no route
 *              to it. Marked amber and said in words.
 *
 * The 'none' note deliberately carries NO LINK. Payer Aliases is executive
 * configuration over a record shared by every resident on that payer; sending an
 * accountant in there mid-worklist to fix one address is how a shared payer gets
 * edited by someone who only meant to fix one case.
 */

function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d, yyyy"); } catch { return String(v); }
}

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Abounding Peace LLC, Legacy Lane +2" — names, never bare LLC codes. */
function nameList(names = [], max = 2) {
  if (names.length === 0) return null;
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} +${names.length - max}`;
}

/**
 * Shown ONLY where `contact_channel === 'none'`. A portal payer renders nothing
 * at all — it is not missing an email, it never had one.
 */
function NoEmailNote({ group }) {
  if (group.contactChannel !== CHANNEL_NONE) return null;
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
      <span>No billing email on file.</span>
    </div>
  );
}

export default function WorklistGroupRow({
  group,
  expanded,
  onToggleExpand,
  selectedIds,
  onToggleSelect,
  onSelectMany,
  expandedIds,
  onToggleItemExpand,
  onAction,
  onToggleDone,
  onMarkGroupDone,
  onEmailGroup,
  today,
}) {
  const selectableIds = group.items.filter((i) => i.caseId).map((i) => i.id);
  const selectedCount = selectableIds.filter((id) => selectedIds.has(id)).length;
  const allSelected = selectableIds.length > 0 && selectedCount === selectableIds.length;

  // Amber is reserved for the one channel that is actually broken. A portal
  // group is configured correctly and reads like any other group.
  const unreachable = group.contactChannel === CHANNEL_NONE;
  const isPortal = group.contactChannel === CHANNEL_PORTAL;

  const renderMember = (item) => (
    <WorklistRow
      key={item.id}
      item={item}
      selected={selectedIds.has(item.id)}
      expanded={expandedIds.has(item.id)}
      onToggleSelect={onToggleSelect}
      onToggleExpand={onToggleItemExpand}
      onAction={onAction}
      onToggleDone={onToggleDone}
      today={today}
    />
  );

  // ── A group of one is just a row ─────────────────────────────────────────
  if (group.itemCount === 1) {
    return (
      <div className={`rounded-md border overflow-hidden ${unreachable ? "border-amber-200" : ""}`}>
        {renderMember(group.items[0])}
        {unreachable && (
          <div className="px-3 pb-2.5 pt-0.5">
            <NoEmailNote group={group} />
          </div>
        )}
      </div>
    );
  }

  // ── A real group ─────────────────────────────────────────────────────────
  return (
    <section
      className={`rounded-md border overflow-hidden ${
        unreachable ? "border-amber-200 bg-amber-50/30" : ""
      } ${group.allDone ? "opacity-60" : ""}`}
    >
      <div className="flex items-start gap-3 px-3 py-2.5 bg-muted/40 border-b">
        <div className="pt-0.5 shrink-0">
          <Checkbox
            checked={allSelected ? true : selectedCount > 0 ? "indeterminate" : false}
            disabled={selectableIds.length === 0}
            onCheckedChange={(v) => onSelectMany(selectableIds, v === true)}
            aria-label={`Select all ${group.itemCount} in ${group.label}`}
          />
        </div>

        <button
          type="button"
          onClick={() => onToggleExpand(group.id)}
          className="flex-1 min-w-0 text-left"
          aria-expanded={expanded}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 min-w-0">
              {expanded ? (
                <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
              )}
              {isPortal ? (
                <Globe
                  className="w-3.5 h-3.5 text-muted-foreground shrink-0"
                  aria-label="Submitted through a payer portal"
                />
              ) : unreachable ? (
                <MailX className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              ) : (
                <Mail className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              )}
              <span
                className={`text-sm font-semibold truncate ${group.allDone ? "line-through" : ""}`}
                title={group.label}
              >
                {group.label}
              </span>
            </span>
            <span className="text-sm font-semibold shrink-0">{money(group.totalAmount)}</span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            <Badge className="text-[10px] border-0 bg-slate-200 text-slate-800 gap-1">
              <Users className="w-3 h-3" />
              {group.itemCount} items
            </Badge>
            {/* The loudest badge on a group. A recipient who gave their word and
                did not keep it is worked before anything else in the group. */}
            {group.brokenPromiseCount > 0 && (
              <Badge className="text-[10px] border-0 bg-red-600 text-white">
                {group.brokenPromiseCount} broken promise
                {group.brokenPromiseCount === 1 ? "" : "s"}
              </Badge>
            )}
            {group.neverContacted > 0 && (
              <Badge className="text-[10px] border-0 bg-red-100 text-red-700">
                {group.neverContacted} never contacted
              </Badge>
            )}
            {/* The members are collapsed by default, so a group whose work has
                been rolled forward three mornings has to say so out here. */}
            {group.staleCount > 0 && (
              <Badge
                className="text-[10px] border-0 bg-amber-100 text-amber-900 gap-1"
                title={`${group.staleCount} item${
                  group.staleCount === 1 ? " has" : "s have"
                } been carried forward without being worked — the oldest for ${
                  group.maxCarriedDays
                } mornings.`}
              >
                <History className="w-3 h-3" />
                {group.staleCount === 1
                  ? `carried ${group.maxCarriedDays} days`
                  : `${group.staleCount} carried, oldest ${group.maxCarriedDays} days`}
              </Badge>
            )}
            {group.doneCount > 0 && (
              <Badge className="text-[10px] border-0 bg-emerald-100 text-emerald-800">
                {group.doneCount} done
              </Badge>
            )}
            {group.trackLabels.map((t) => (
              <Badge key={t} variant="outline" className="text-[10px] bg-slate-50 text-slate-600 border-slate-200">
                {t}
              </Badge>
            ))}
          </div>

          <div className="text-[11px] text-muted-foreground mt-0.5 space-y-0.5">
            {group.payerNames.length > 0 && <p className="truncate">{nameList(group.payerNames, 3)}</p>}
            {group.llcNames.length > 0 && (
              <p className="truncate">
                {group.llcNames.length} LLC{group.llcNames.length === 1 ? "" : "s"} ·{" "}
                {nameList(group.llcNames)}
              </p>
            )}
            {group.oldestDueDate && <p>Oldest due {fmtDate(group.oldestDueDate)}</p>}
          </div>
        </button>

        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={!group.hasEmail}
            title={
              group.hasEmail
                ? `Email ${group.recipientEmail} about all ${group.itemCount} items`
                : isPortal
                  ? `${
                      group.portalLabel || "This payer"
                    } is submitted through a portal — there is no billing email to send to.`
                  : "No billing email on file for this payer."
            }
            onClick={() => group.hasEmail && onEmailGroup?.(group)}
          >
            <Mail className="w-3 h-3 mr-1.5" />Email recipient
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => onMarkGroupDone?.(group)}
            title={group.allDone ? "Reopen every item in this group" : "Mark every item in this group done"}
          >
            {group.allDone ? (
              <><Undo2 className="w-3 h-3 mr-1.5" />Reopen all</>
            ) : (
              <><Check className="w-3 h-3 mr-1.5" />Mark all done</>
            )}
          </Button>
        </div>
      </div>

      {unreachable && (
        <div className="px-3 py-2 border-b bg-amber-50/60">
          <NoEmailNote group={group} />
        </div>
      )}

      {expanded && <div>{group.items.map(renderMember)}</div>}
    </section>
  );
}
