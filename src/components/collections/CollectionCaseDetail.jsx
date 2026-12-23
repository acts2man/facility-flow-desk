import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { format, parseISO, differenceInDays } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { filterThreadsByAccess } from "@/lib/threadAccess";
import { Phone, Mail, MessageSquare, ExternalLink, DollarSign, AlertTriangle, Pencil, CheckCircle2 } from "lucide-react";
import { agingBucketBadgeClass, agingBucketLabel, isCurrentBucket } from "@/lib/collectionsAging";
import { useCollectionCaseInvoices, distinctPayerNames } from "@/hooks/useCollectionCaseInvoices";
import CollectionEffortTimeline from "./CollectionEffortTimeline";
import CollectionCaseInvoiceList from "./CollectionCaseInvoiceList";
import CollectionCasePTPList from "./CollectionCasePTPList";
import LogContactDialog from "./LogContactDialog";
import LogEscalationDialog from "./LogEscalationDialog";
import AddPTPDialog from "./AddPTPDialog";
import EditFollowUpDialog from "./EditFollowUpDialog";
import RecordArrangementDialog from "./RecordArrangementDialog";
import ArrangementCard from "./ArrangementCard";
import RecordOnlyCard from "./RecordOnlyCard";
import ResidentIncomeLine from "./ResidentIncomeLine";
import { useCaseArrangement, useArrangementMutations } from "@/hooks/usePaymentArrangements";

const STATUS_LABELS = {
  active: "Active",
  payment_plan: "Payment Plan",
  final_demand: "Final Demand",
  sent_to_collections: "Sent to Collections",
  closed: "Closed",
};

const STATUS_COLORS = {
  active:              "bg-blue-100 text-blue-700",
  payment_plan:        "bg-amber-100 text-amber-800",
  final_demand:        "bg-orange-100 text-orange-700",
  sent_to_collections: "bg-red-100 text-red-700",
  closed:              "bg-gray-100 text-gray-600",
};

const PRIORITY_COLORS = {
  low:      "bg-gray-100 text-gray-700",
  medium:   "bg-blue-100 text-blue-700",
  high:     "bg-orange-100 text-orange-700",
  critical: "bg-red-100 text-red-700 font-bold",
};

export default function CollectionCaseDetail({ collectionCase, resident }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();

  const [logContactOpen, setLogContactOpen] = useState(false);
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [ptpOpen, setPtpOpen] = useState(false);
  const [editFollowUpOpen, setEditFollowUpOpen] = useState(false);
  const [arrangementOpen, setArrangementOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("invoices");

  const residentName = resident
    ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Unknown resident"
    : "Unknown resident";

  // The arrangement on this case, if any. `payment_plan_period_status()` — the
  // same function the worklist sweep runs — decides whether this period is met,
  // so the card here and the queue can never disagree about the same person.
  const {
    plan: arrangement,
    status: arrangementStatus,
    isLoading: arrangementLoading,
  } = useCaseArrangement(collectionCase.id);
  const { cancel: cancelArrangement } = useArrangementMutations();

  // Per-case data loads
  const { data: ptps = [] } = useQuery({
    queryKey: ["case-ptps", collectionCase.id],
    queryFn: () => base44.entities.PromiseToPay.filter({ collection_case_id: collectionCase.id }, "-promise_date", 50),
    enabled: !!collectionCase.id,
    staleTime: 30_000,
  });

  const { data: threadsRaw = [] } = useQuery({
    queryKey: ["collections-threads", collectionCase.resident_id],
    queryFn: () => base44.entities.CommunicationThread.filter({ resident_id: collectionCase.resident_id }, "-last_message_at", 25),
    enabled: !!collectionCase.resident_id,
    staleTime: 30_000,
  });
  const threads = useMemo(
    () => filterThreadsByAccess(threadsRaw, user, functionalRole).slice(0, 5),
    [threadsRaw, user, functionalRole]
  );

  const { data: billingContacts = [] } = useQuery({
    queryKey: ["billing-contacts", "active"],
    queryFn: () => base44.entities.BillingContact.filter({ status: "active" }, "-updated_date", 500),
    staleTime: 5 * 60 * 1000,
  });
  const { data: residentProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", "by-resident", collectionCase.resident_id],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: collectionCase.resident_id }),
    enabled: !!collectionCase.resident_id,
    staleTime: 60_000,
  });
  const residentContacts = useMemo(() => {
    const contactIds = new Set(
      residentProfiles.map(p => p.billing_contact_id).filter(Boolean)
    );
    return billingContacts.filter(c => contactIds.has(c.id));
  }, [residentProfiles, billingContacts]);

  // Every payer actually involved in the case. collectionCase.payer_name is only
  // the OLDEST OVERDUE invoice's payer — a per-resident case routinely spans
  // several payers (e.g. a Private Pay portion plus a Kaiser invoice), so the
  // stored field alone hides payers from the operator. This reads the same
  // React Query cache entry the Invoices tab already populates at scope
  // 'in_collections', so it costs no additional request.
  const { data: inCollectionsRows = [] } = useCollectionCaseInvoices(collectionCase.id, "in_collections");
  const casePayers = useMemo(() => distinctPayerNames(inCollectionsRows), [inCollectionsRows]);

  // Header metrics
  const lastContactLabel = useMemo(() => {
    if (!collectionCase.last_attempt_date) return "Never contacted";
    try {
      const d = differenceInDays(new Date(), parseISO(collectionCase.last_attempt_date));
      return d <= 0 ? "Today" : `${d}d ago`;
    } catch { return collectionCase.last_attempt_date; }
  }, [collectionCase.last_attempt_date]);

  const followUpLabel = collectionCase.next_follow_up_date || "—";

  const closeMutation = useMutation({
    mutationFn: async () => {
      await base44.entities.CollectionCase.update(collectionCase.id, { status: "closed" });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      toast({ title: "Case closed" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="flex flex-col h-full">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="border-b p-4 space-y-3 shrink-0">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Link to={`/residents/${collectionCase.resident_id}?tab=billing`} className="text-lg font-semibold text-primary hover:underline">
                {residentName}
              </Link>
              <Badge className={`text-xs border-0 ${STATUS_COLORS[collectionCase.status] || "bg-gray-100"}`}>
                {STATUS_LABELS[collectionCase.status] || collectionCase.status}
              </Badge>
              {collectionCase.priority && (
                <Badge className={`text-xs border-0 ${PRIORITY_COLORS[collectionCase.priority] || "bg-gray-100"}`}>
                  {collectionCase.priority}
                </Badge>
              )}
              {collectionCase.aging_bucket && (
                <Badge variant="outline" className={`text-xs ${agingBucketBadgeClass(collectionCase.aging_bucket)}`}>
                  {agingBucketLabel(collectionCase.aging_bucket)}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mt-1.5">
              <span>
                <strong className="text-foreground font-semibold">${(collectionCase.balance_due || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</strong>
                {isCurrentBucket(collectionCase.aging_bucket) ? " balance (not yet due)" : " balance"}
              </span>
              {/* What the resident receives each month, where the claim that
                  there is none gets made. Reference only — never a rate. The
                  resident row is already loaded here, so this costs no fetch. */}
              <ResidentIncomeLine resident={resident} />
              <span>Last contact: <strong className="text-foreground">{lastContactLabel}</strong></span>
              <span>Next follow-up: <strong className="text-foreground">{followUpLabel}</strong></span>
              {collectionCase.attempt_count > 0 && <span>{collectionCase.attempt_count} attempt{collectionCase.attempt_count === 1 ? "" : "s"}</span>}
              {collectionCase.payer_name && <span>Oldest overdue payer: {collectionCase.payer_name}</span>}
            </div>
            {casePayers.length > 1 && (
              <div className="flex flex-wrap items-center gap-1 mt-1.5">
                <span className="text-xs text-muted-foreground">Payers in this case:</span>
                {casePayers.map(name => (
                  <Badge key={name} variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-200">
                    {name}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-2 flex-wrap">
          <Button size="sm" onClick={() => setLogContactOpen(true)}>
            <Phone className="w-3.5 h-3.5 mr-1.5" />Log Contact
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPtpOpen(true)} className="text-blue-700 border-blue-200 hover:bg-blue-50">
            <DollarSign className="w-3.5 h-3.5 mr-1.5" />Add Promise to Pay
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEscalateOpen(true)} className="text-amber-800 border-amber-300 hover:bg-amber-50">
            <AlertTriangle className="w-3.5 h-3.5 mr-1.5" />Mark Escalated
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEditFollowUpOpen(true)}>
            <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit Follow-Up
          </Button>
          {collectionCase.status !== "closed" && (
            <Button size="sm" variant="outline" onClick={() => { if (window.confirm("Close this case?")) closeMutation.mutate(); }} disabled={closeMutation.isPending}>
              <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />Mark Closed
            </Button>
          )}
        </div>

        <RecordOnlyCard collectionCase={collectionCase} />

        {/* What was agreed. Sits with the case's own facts rather than behind a
            tab: an arrangement is the reason this case behaves differently from
            every other one on the list, and it was invisible before. */}
        <ArrangementCard
          plan={arrangement}
          status={arrangementStatus}
          isLoading={arrangementLoading}
          onRecord={() => setArrangementOpen(true)}
          onCancel={() => {
            if (window.confirm("Cancel this arrangement? The case returns to the normal collections ladder.")) {
              cancelArrangement.mutate(
                { planId: arrangement.id },
                {
                  onSuccess: () => toast({ title: "Arrangement cancelled" }),
                  onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
                }
              );
            }
          }}
        />
      </div>

      {/* ── Tabs ───────────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto p-4">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="grid grid-cols-5 w-full max-w-xl">
            <TabsTrigger value="invoices">Invoices</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
            <TabsTrigger value="ptps">PTPs</TabsTrigger>
            <TabsTrigger value="comms">Comms</TabsTrigger>
            <TabsTrigger value="contacts">Contacts</TabsTrigger>
          </TabsList>

          <TabsContent value="invoices" className="mt-4">
            <CollectionCaseInvoiceList
              caseId={collectionCase.id}
              caseBalanceDue={collectionCase.balance_due || 0}
            />
          </TabsContent>

          <TabsContent value="timeline" className="mt-4">
            <CollectionEffortTimeline collectionCaseId={collectionCase.id} />
          </TabsContent>

          <TabsContent value="ptps" className="mt-4">
            <CollectionCasePTPList ptps={ptps} residentId={collectionCase.resident_id} />
          </TabsContent>

          <TabsContent value="comms" className="mt-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs text-muted-foreground">Last {threads.length} thread{threads.length === 1 ? "" : "s"} (filtered to what you can access)</span>
              <Link to={`/residents/${collectionCase.resident_id}?tab=communications`} className="text-xs text-primary hover:underline inline-flex items-center gap-1">
                View all <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
            {threads.length === 0 ? (
              <div className="text-xs text-muted-foreground py-4">No accessible communication threads for this resident.</div>
            ) : (
              <div className="space-y-1.5">
                {threads.map(t => {
                  const Icon = (t.source_channel === "sms" || t.source_channel === "voice") ? MessageSquare : Mail;
                  const dateStr = t.last_message_at ? format(parseISO(t.last_message_at), "MMM d, yyyy h:mm a") : "";
                  return (
                    <Link key={t.id} to={`/communications?thread=${t.id}`} className="flex items-start gap-2 py-2 px-3 rounded-md border hover:bg-muted/30 transition-colors">
                      <Icon className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{t.subject || "(no subject)"}</p>
                        <p className="text-xs text-muted-foreground truncate">{dateStr} · {t.status || "—"}{t.department_key ? ` · ${t.department_key}` : ""}</p>
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="contacts" className="mt-4">
            {residentContacts.length === 0 ? (
              <div className="text-xs text-muted-foreground py-4">No billing contacts linked to this resident's profiles.</div>
            ) : (
              <div className="space-y-2">
                {residentContacts.map(c => (
                  <Card key={c.id}>
                    <CardContent className="p-3 text-sm">
                      <p className="font-semibold">{c.name || "—"}</p>
                      <p className="text-xs text-muted-foreground">{c.type || "—"}{c.relationship_to_resident ? ` · ${c.relationship_to_resident}` : ""}</p>
                      <div className="flex flex-wrap gap-x-4 text-xs mt-1">
                        {c.email && <span>{c.email}</span>}
                        {c.phone && <span>{c.phone}</span>}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* ── Dialogs ───────────────────────────────────────────────────────── */}
      <LogContactDialog open={logContactOpen} onOpenChange={setLogContactOpen} collectionCase={collectionCase} residentName={residentName} />
      <LogEscalationDialog open={escalateOpen} onOpenChange={setEscalateOpen} collectionCase={collectionCase} residentName={residentName} />
      <AddPTPDialog open={ptpOpen} onOpenChange={setPtpOpen} collectionCase={collectionCase} />
      <EditFollowUpDialog open={editFollowUpOpen} onOpenChange={setEditFollowUpOpen} collectionCase={collectionCase} />
      <RecordArrangementDialog
        open={arrangementOpen}
        onOpenChange={setArrangementOpen}
        collectionCase={collectionCase}
        residentName={residentName}
      />
    </div>
  );
}
