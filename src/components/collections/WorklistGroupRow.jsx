import React from "react";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Check, Mail, AlertTriangle, ExternalLink } from "lucide-react";

/**
 * WorklistGroupRow — one RECIPIENT's worth of today's work.
 *
 * Collections is done per recipient, not per resident. One fiduciary receives
 * four residents across four LLCs and gets one conversation; a private-pay
 * contact can receive six separate invoices in a single morning. The group
 * header answers "who am I contacting, about how much, and how far behind";
 * expanding shows the unchanged case rows underneath, so the detail and the row
 * actions are the same ones the flat list has.
 *
 * THE HEADER CHECKBOX FEEDS THE SAME BULK DIALOG a manual multi-select does.
 * There is deliberately no second update path for groups: a group is a way of
 * selecting cases, not a different kind of thing to write.
 *
 * A RECIPIENT WITH NO ADDRESS IS A WARNING, NOT A ROW.
 * `has_email = false` means the sweep found nothing to send to — no delivery
 * email, no billing-profile address, no `payer_alias.invoice_email`. That is
 * unbillable work sitting on the list, so the group reads amber, says where to
 * fix it, and its email action is disabled rather than silently failing later.
 * A portal payer is different and says so: there IS a channel, it is just a
 * manual upload.
 */

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d"); } catch { return String(v); }
}

/** "4 residents · 4 LLCs · Private Pay" — what makes this recipient one
 *  conversation, without repeating the label already in the heading. */
function summaryLine(group) {
  const parts = [];
  if (group.residents.length > 0) {
    parts.push(
      group.residents.length === 1
        ? group.residents[0]
        : `${group.residents.length} residents`
    );
  }
  if (group.llcNames.length > 1) parts.push(`${group.llcNames.length} LLCs`);
  else if (group.llcNames.length === 1) parts.push(group.llcNames[0]);
  if (group.payerNames.length > 1) parts.push(`${group.payerNames.length} payers`);
  else if (group.payerNames.length === 1) parts.push(group.payerNames[0]);
  return parts.join(" · ");
}

export default function WorklistGroupRow({
  group,
  expanded,
  onToggleExpand,
  allSelected,
  someSelected,
  onSelectAll,
  onMarkAllDone,
  onEmailRecipient,
  children,
}) {
  const warn = !group.hasEmail && group.contactChannel !== "portal";
  const portal = group.contactChannel === "portal";
  const done = group.allDone;

  return (
    <section
      className={`rounded-md border overflow-hidden ${
        warn ? "border-amber-300 bg-amber-50/40" : ""
      } ${done ? "opacity-70" : ""}`}
    >
      <div className={`flex items-start gap-2 px-3 py-2 border-b ${warn ? "bg-amber-50" : "bg-muted/40"}`}>
        {onSelectAll && (
          <div className="pt-1 shrink-0">
            <Checkbox
              checked={allSelected ? true : someSelected ? "indeterminate" : false}
              onCheckedChange={(v) => onSelectAll(v === true)}
              aria-label={`Select all ${group.itemCount} for ${group.label}`}
            />
          </div>
        )}

        <button
          type="button"
          onClick={() => onToggleExpand(group.key)}
          className="flex-1 min-w-0 text-left"
          aria-expanded={expanded}
        >
          <div className="flex items-center gap-2 min-w-0">
            {expanded ? (
              <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
            ) : (
              <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
            )}
            <span className={`text-sm font-semibold truncate ${done ? "line-through" : ""}`}>
              {group.label}
            </span>
            <Badge className="text-[10px] border-0 bg-slate-100 text-slate-700 shrink-0">
              {group.itemCount}
            </Badge>
            <span className="text-sm font-semibold shrink-0 ml-auto">
              {money(group.totalAmount)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap mt-1 pl-6">
            {summaryLine(group) && (
              <span className="text-xs text-muted-foreground truncate">{summaryLine(group)}</span>
            )}
            {group.isOrg && (
              <Badge variant="outline" className="text-[10px] bg-slate-50 text-slate-600 border-slate-200">
                {group.recipientEmails.length > 1
                  ? `${group.recipientEmails.length} addresses`
                  : "organisation"}
              </Badge>
            )}
            {group.neverContacted > 0 && (
              <Badge variant="outline" className="text-[10px] bg-red-50 text-red-700 border-red-200">
                {group.neverContacted} never contacted
              </Badge>
            )}
            {group.oldestDueDate && (
              <span className="text-[11px] text-muted-foreground">
                oldest due {fmtDate(group.oldestDueDate)}
              </span>
            )}
            {group.doneCount > 0 && (
              <span className={`text-[11px] ${done ? "text-emerald-700 font-medium" : "text-muted-foreground"}`}>
                {done ? "all done" : `${group.doneCount} of ${group.itemCount} done`}
              </span>
            )}
          </div>

        </button>

        <div className="flex items-center gap-1 shrink-0 pt-0.5">
          <span
            title={
              group.hasEmail
                ? undefined
                : portal
                  ? "This payer is billed through a portal, not by email."
                  : "No billing email on file for this payer."
            }
          >
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              disabled={!group.hasEmail || !onEmailRecipient}
              onClick={() => onEmailRecipient?.(group)}
            >
              <Mail className="w-3.5 h-3.5 mr-1.5" />
              Email recipient
            </Button>
          </span>
          {onMarkAllDone && !done && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={() => onMarkAllDone(group)}
              title={`Mark all ${group.openCount} open items for ${group.label} done for today`}
            >
              <Check className="w-3.5 h-3.5 mr-1.5" />Mark all done
            </Button>
          )}
        </div>
      </div>

      {/* Deliberately OUTSIDE the expand button: the fix link is an anchor, and
          an anchor nested inside a button is invalid markup whose click the
          browser is entitled to route to either one. */}
      {warn && (
        <p className="text-[11px] text-amber-900 px-3 py-1.5 flex items-start gap-1.5 border-b bg-amber-50/60">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
          <span>
            No billing email on file — add one on the{" "}
            <Link to="/payer-aliases" className="underline font-medium">
              Payer Aliases screen
            </Link>
            .
          </span>
        </p>
      )}

      {portal && (
        <p className="text-[11px] text-slate-700 px-3 py-1.5 flex items-start gap-1.5 border-b bg-slate-50">
          <ExternalLink className="w-3 h-3 mt-0.5 shrink-0" />
          <span>
            Submitted through {group.portalLabel || "the payer portal"} — there is no email address
            for this payer.
          </span>
        </p>
      )}

      {expanded && <div>{children}</div>}
    </section>
  );
}
