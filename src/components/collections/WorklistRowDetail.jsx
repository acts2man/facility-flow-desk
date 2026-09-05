import React, { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Mail, Phone, User, ExternalLink, FileText, CalendarClock, DollarSign, HandCoins } from "lucide-react";
import { useCollectionCaseInvoices } from "@/hooks/useCollectionCaseInvoices";
import { useCaseArrangement } from "@/hooks/usePaymentArrangements";
import ArrangementCard from "./ArrangementCard";
import ResidentIncomeLine from "./ResidentIncomeLine";
import { ptpStatusBadgeClass, ptpStatusLabel } from "@/lib/ptpStatus";

/**
 * WorklistRowDetail — everything needed to work a row, inline under it.
 *
 * The point of the worklist is that nobody has to leave it. Expanding a row
 * shows who to call, what they owe, what happened last time, and when we said
 * we would come back — the four things an operator otherwise opened three
 * screens to assemble.
 *
 * Loads only when the row is actually open (`enabled` on every query), so fifty
 * collapsed rows cost nothing. The invoice list comes from
 * `get_collection_case_invoices` — the RPC, not the worklist sweep — so what the
 * operator reads is the same authority the case-detail pane uses.
 *
 * A ROW WITHOUT A CASE STILL WORKS. `pre_due_manual` rows name one
 * hand-delivered invoice and may have no open collection case behind them (the
 * sweep left-joins). Those rows show the invoice and the resident's billing
 * contacts, and the case-only actions are withheld rather than throwing.
 *
 * PROMISE BADGES CARRY THEIR STATUS, FROM ONE PLACE. Labels and colours come
 * from lib/ptpStatus so every screen says "Kept late" and "Payment recorded"
 * the same way — and so a `recorded` row (a remittance line, never a promise
 * anyone made) can never be painted as one.
 *
 * AN ARRANGEMENT IS SHOWN WHERE IT MATTERS MOST. A case on a current
 * arrangement is not on this list at all — the sweep stands it down. So the
 * arrangement card here is either the explanation for a `plan_missed` row (what
 * was agreed, and what has landed against it this month) or the record on a
 * case whose arrangement has since ended. Where there is none, the action is
 * offered: the whole failure this replaces was an agreement nobody wrote down.
 */
function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d, yyyy"); } catch { return String(v); }
}

const METHOD_LABELS = {
  phone: "Phone", text: "Text", email: "Email",
  in_person: "In person", mail: "Mail", other: "Other", system: "System",
};

export default function WorklistRowDetail({ item, onAction }) {
  const caseId = item.caseId;
  const residentId = item.residentId;
  const residentName = item.residentName;

  const { data: invoices = [], isLoading: invoicesLoading } = useCollectionCaseInvoices(
    caseId,
    "in_collections"
  );

  // The arrangement, if this case is on one. Both reads are the database's:
  // the plan row, and payment_plan_period_status() for this period's verdict.
  const { plan: arrangement, status: arrangementStatus } = useCaseArrangement(caseId);

  // Most recent effort — the "what happened last time" line. One row.
  const { data: efforts = [] } = useQuery({
    queryKey: ["case-efforts", caseId, "latest"],
    queryFn: () =>
      base44.entities.CollectionEffort.filter({ collection_case_id: caseId }, "-contact_date", 1),
    enabled: !!caseId,
    staleTime: 30_000,
  });
  const lastEffort = efforts[0] || null;

  // Billing contacts for the resident, via their billing profiles. The profile
  // carries denormalized contact fields AND may point at a billing_contact row;
  // prefer the linked row when there is one, fall back to the profile's copy.
  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", "by-resident", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 60_000,
  });
  const { data: billingContacts = [] } = useQuery({
    queryKey: ["billing-contacts", "active"],
    queryFn: () => base44.entities.BillingContact.filter({ status: "active" }, "-updated_date", 500),
    staleTime: 5 * 60 * 1000,
  });

  const contacts = useMemo(() => {
    const byId = Object.fromEntries(billingContacts.map((c) => [c.id, c]));
    const seen = new Set();
    const out = [];
    for (const p of profiles) {
      if (p.is_soft_deleted) continue;
      const linked = p.billing_contact_id ? byId[p.billing_contact_id] : null;
      const name = (linked?.name || p.billing_contact_name || "").trim();
      const email = (linked?.email || p.billing_contact_email || p.payer_email || "").trim();
      const phone = (linked?.phone || p.billing_contact_phone || "").trim();
      if (!name && !email && !phone) continue;
      const key = `${name}|${email}|${phone}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, name, email, phone, payer: p.payer_name || null });
    }
    return out;
  }, [profiles, billingContacts]);

  // What the call is actually about. An invoice-scoped row (hand-delivered
  // pre-due) names THAT invoice; a case row names the oldest past-due date the
  // case is anchored on. Saying nothing would read as "no invoices".
  const periodLine = useMemo(() => {
    const inv = item.invoice;
    if (inv) {
      const span =
        inv.period_start && inv.period_end
          ? `${fmtDate(inv.period_start)} – ${fmtDate(inv.period_end)}`
          : null;
      return {
        label: inv.number ? `Invoice ${inv.number}` : "Invoice",
        value: span
          ? `${span}${inv.due_date ? ` · due ${fmtDate(inv.due_date)}` : ""}`
          : inv.due_date
            ? `due ${fmtDate(inv.due_date)}`
            : "—",
      };
    }
    const oldest = item.collectionCase?.oldest_due_date;
    if (oldest) return { label: "Oldest past due", value: fmtDate(oldest) };
    return null;
  }, [item.invoice, item.collectionCase]);

  const invoiceCount = caseId ? (invoicesLoading ? null : invoices.length) : item.invoice ? 1 : 0;

  return (
    <div className="border-t bg-muted/20 px-4 py-3 space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        {/* Who to talk to */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Billing contact
          </p>
          {contacts.length === 0 ? (
            <p className="text-xs text-amber-700">
              No billing contact on file — nobody to call. Add one on the resident&apos;s billing tab.
            </p>
          ) : (
            contacts.slice(0, 3).map((c) => (
              <div key={c.key} className="text-xs space-y-0.5">
                <p className="font-medium text-foreground flex items-center gap-1.5">
                  <User className="w-3 h-3 text-muted-foreground" />
                  {c.name || "(unnamed contact)"}
                  {c.payer && <span className="text-muted-foreground font-normal">· {c.payer}</span>}
                </p>
                {c.email && (
                  <p className="flex items-center gap-1.5 text-muted-foreground">
                    <Mail className="w-3 h-3" />
                    <a href={`mailto:${c.email}`} className="hover:underline">{c.email}</a>
                  </p>
                )}
                {c.phone && (
                  <p className="flex items-center gap-1.5 text-muted-foreground">
                    <Phone className="w-3 h-3" />
                    <a href={`tel:${c.phone}`} className="hover:underline">{c.phone}</a>
                  </p>
                )}
              </div>
            ))
          )}
        </div>

        {/* What they owe */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Open invoices
          </p>
          <p className="text-sm font-medium flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-muted-foreground" />
            {invoiceCount === null ? "…" : `${invoiceCount} invoice${invoiceCount === 1 ? "" : "s"}`}
            {invoicesLoading && <span className="text-xs text-muted-foreground">loading…</span>}
          </p>
          {periodLine && (
            <p className="text-xs text-muted-foreground">
              {periodLine.label}: {periodLine.value}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            ${(item.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })} on this item
          </p>
          {/* What the resident receives each month — the counterweight to "there
              is no money", read before the call. Reference only, never a rate.
              Fetches the four income columns, not a resident row: this renders
              inside the worklist. */}
          <ResidentIncomeLine residentId={residentId} className="text-xs text-muted-foreground" />
          {residentId && (
            <Link
              to={`/residents/${residentId}?tab=billing`}
              className="text-xs text-primary hover:underline inline-flex items-center gap-1"
            >
              Open resident billing <ExternalLink className="w-3 h-3" />
            </Link>
          )}
        </div>

        {/* What happened, and what's next */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Last contact
          </p>
          {!caseId ? (
            <p className="text-xs text-muted-foreground">
              No open collection case — this invoice is not yet past due, so there is no contact
              history to read.
            </p>
          ) : !item.lastAttemptDate ? (
            <p className="text-xs font-medium text-red-600">Never contacted</p>
          ) : (
            <div className="text-xs space-y-0.5">
              <p className="font-medium text-foreground">
                {fmtDate(item.lastAttemptDate)}
                {item.lastAttemptMethod ? ` · ${METHOD_LABELS[item.lastAttemptMethod] || item.lastAttemptMethod}` : ""}
              </p>
              {lastEffort?.notes ? (
                <p className="text-muted-foreground line-clamp-3">&quot;{lastEffort.notes}&quot;</p>
              ) : (
                <p className="text-muted-foreground italic">No note recorded</p>
              )}
              {lastEffort?.contact_name && (
                <p className="text-muted-foreground">Spoke with {lastEffort.contact_name}</p>
              )}
            </div>
          )}
          {caseId && (
            <p className="text-xs text-muted-foreground flex items-center gap-1.5 pt-1">
              <CalendarClock className="w-3 h-3" />
              Next follow-up:{" "}
              <span className="font-medium text-foreground">
                {item.nextFollowUpDate ? fmtDate(item.nextFollowUpDate) : "not set"}
              </span>
            </p>
          )}
          {item.activePTP && (
            <Badge
              variant="outline"
              className={`text-[10px] gap-1 ${ptpStatusBadgeClass(item.activePTP.status)}`}
            >
              <DollarSign className="w-3 h-3" />
              {ptpStatusLabel(item.activePTP.status)} · $
              {(Number(item.activePTP.amount) || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
              {item.activePTP.promise_date ? ` by ${fmtDate(item.activePTP.promise_date)}` : ""}
            </Badge>
          )}
          {item.brokenPromise && (
            <Badge
              variant="outline"
              className={`text-[10px] gap-1 ${ptpStatusBadgeClass("broken")}`}
            >
              <DollarSign className="w-3 h-3" />
              {ptpStatusLabel("broken")} · $
              {(item.promisedAmount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
              {item.promisedDate ? ` due ${fmtDate(item.promisedDate)}` : ""}
              {item.promiseReceived > 0
                ? ` · $${item.promiseReceived.toLocaleString("en-US", { minimumFractionDigits: 2 })} received`
                : ""}
            </Badge>
          )}
        </div>
      </div>

      {/* What was agreed. Only where there IS an agreement — the offer to record
          one lives in the action row below, so an empty card never takes space
          on the forty rows that have nothing to show. */}
      {arrangement && (
        <ArrangementCard plan={arrangement} status={arrangementStatus} />
      )}

      {/* Row actions — everything workable without leaving the list. Every one
          of them writes a collection_effort, so they need a case — except
          "Record arrangement", which writes only the arrangement itself. */}
      <div className="flex flex-wrap gap-2 pt-1">
        {caseId ? (
          <>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAction("log_call", item)}>
              <Phone className="w-3 h-3 mr-1.5" />Log call
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAction("send_reminder", item)}>
              <Mail className="w-3 h-3 mr-1.5" />Send reminder
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAction("ptp", item)}>
              <DollarSign className="w-3 h-3 mr-1.5" />Promise to pay
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAction("follow_up", item)}>
              <CalendarClock className="w-3 h-3 mr-1.5" />Set follow-up
            </Button>
            {!arrangement && (
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAction("arrangement", item)}>
                <HandCoins className="w-3 h-3 mr-1.5" />Record arrangement
              </Button>
            )}
          </>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            No open collection case behind this row, so there is nothing to log a contact against.
            Deliver the invoice and tick it done.
          </p>
        )}
        <span className="text-[11px] text-muted-foreground self-center ml-auto">{residentName}</span>
      </div>
    </div>
  );
}
