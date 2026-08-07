/**
 * Operations → Licensing. facility_licensing_visit and its three child tables.
 *
 * A timeline of CCLD visits, newest first. Each row summarises the visit; the
 * expansion carries the full LIC809/LIC9099 record — header, narrative,
 * allegations, deficiencies and civil penalties.
 *
 * The two colour rules that carry meaning:
 *   • Outcome badge — substantiated / deficiencies_cited red, pending and
 *     needs_further_investigation amber, unsubstantiated / no_deficiencies
 *     green, inconclusive / other grey.
 *   • A deficiency card turns red with "POC OVERDUE" when its plan of
 *     correction is past due and still open, amber when it is due inside 14
 *     days. The comparison runs against the Pacific calendar date (todayLA) —
 *     a UTC "today" would call a POC overdue up to a day early.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertTriangle, ChevronDown, ChevronRight, ClipboardList, FileText,
  Pencil, Trash2,
} from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import {
  associationName, deleteLicensingVisit, humanize, listAssociations, listLicensingVisits,
  listStaffForPicker,
} from "@/lib/facilityOperationsData";
import {
  documentsQueryKey, getSignedUrlForPath, legacyStoragePathFromUrl, listFacilityDocuments,
} from "@/lib/facilityDocumentsData";
import LicensingVisitDialog from "@/components/carehome/operations/LicensingVisitDialog";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  ConfirmDialog, DetailItem, EmptyState, ErrorState, ListSkeleton, TabHeader, ToneBadge,
  daysUntil, fmtDate, fmtMoney, fmtTime, recordAnchorId, text, useFocusedRecord,
} from "@/components/carehome/operations/opsUi";

const POC_WARNING_DAYS = 14;

const OUTCOME_TONE = {
  substantiated: "red",
  deficiencies_cited: "red",
  needs_further_investigation: "amber",
  pending: "amber",
  unsubstantiated: "green",
  no_deficiencies: "green",
  inconclusive: "grey",
  other: "grey",
};

const FINDING_TONE = {
  substantiated: "red",
  needs_further_investigation: "amber",
  pending: "amber",
  unsubstantiated: "green",
  inconclusive: "grey",
};

const DEFICIENCY_STATUS_TONE = {
  open: "red",
  poc_submitted: "amber",
  appealed: "amber",
  cleared: "green",
  overturned: "green",
};

/** Compare two person names loosely: case, punctuation and word order ignored. */
function namesMatch(a, b) {
  const tokens = (s) => new Set(
    String(s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(t => t.length > 1),
  );
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return false;
  const [small, large] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  return [...small].every(t => large.has(t));
}

export default function LicensingTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const [expanded, setExpanded] = useState(() => new Set());
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const queryKey = ["facility-ops", "licensing", facilityId];
  const { data: visits = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listLicensingVisits(facilityId),
    enabled: !!facilityId,
  });

  // Active administrators, for the "administrator of record" cross-check.
  const { data: associations = [] } = useQuery({
    queryKey: ["facility-ops", "associations", facilityId, false],
    queryFn: () => listAssociations(facilityId, { includeRemoved: false }),
    enabled: !!facilityId,
  });
  const { data: staff = [] } = useQuery({
    queryKey: ["facility-ops", "staff-picker"],
    queryFn: listStaffForPicker,
    staleTime: 5 * 60 * 1000,
  });
  const staffById = useMemo(() => new Map(staff.map(s => [s.id, s])), [staff]);

  const activeAdministrators = useMemo(
    () => associations
      .filter(a => a.association_role === "administrator" && a.status === "active")
      .map(a => associationName(a, staffById)),
    [associations, staffById],
  );

  // Which visits already have facility_document rows. Scans are being migrated
  // off facility_licensing_visit.document_urls: new uploads land in
  // facility_document, and the legacy column is still READ so nothing that was
  // uploaded before the move disappears — but a visit that has facility_document
  // rows shows those and stops showing the legacy list.
  const { data: visitDocuments = [] } = useQuery({
    queryKey: documentsQueryKey(facilityId, ["licensing-visit-index"]),
    queryFn: () => listFacilityDocuments(facilityId, { entityType: "licensing_visit" }),
    enabled: !!facilityId,
  });
  const visitsWithDocuments = useMemo(
    () => new Set(visitDocuments.map(d => d.entity_id).filter(Boolean)),
    [visitDocuments],
  );

  const deleteMutation = useMutation({
    mutationFn: (id) => deleteLicensingVisit(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["facility-ops", "licensing-summary", facilityId] });
      setDeleting(null);
      toast({ title: "Visit deleted" });
    },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const unpaidTotal = useMemo(
    () => visits
      .flatMap(v => v.penalties)
      .filter(p => !p.paid)
      .reduce((sum, p) => sum + (Number(p.total_amount) || 0), 0),
    [visits],
  );

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  const jumpToVisit = (visitId) => {
    setExpanded(prev => new Set(prev).add(visitId));
    requestAnimationFrame(() => {
      document.getElementById(`licensing-visit-${visitId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const visitById = useMemo(() => new Map(visits.map(v => [v.id, v])), [visits]);

  useFocusedRecord(focusId, setExpanded);

  return (
    <div className="space-y-4">
      <TabHeader
        title="Licensing"
        description="CCLD visits, allegations, deficiencies and civil penalties for this home."
        actionLabel="Add visit"
        onAction={() => setEditing({})}
      >
        {unpaidTotal > 0 && (
          <ToneBadge tone="red" icon={AlertTriangle}>
            {fmtMoney(unpaidTotal)} unpaid penalties
          </ToneBadge>
        )}
      </TabHeader>

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="licensing visits" />
      ) : visits.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title="No licensing visits recorded"
          description="Log each CCLD visit with its allegations, deficiencies and any civil penalties."
          actionLabel="Add visit"
          onAction={() => setEditing({})}
        />
      ) : (
        <div className="space-y-3">
          {visits.map(visit => (
            <VisitRow
              key={visit.id}
              visit={visit}
              facilityId={facilityId}
              hasFacilityDocuments={visitsWithDocuments.has(visit.id)}
              today={today}
              expanded={expanded.has(visit.id)}
              onToggle={() => toggle(visit.id)}
              onEdit={() => setEditing(visit)}
              onDelete={() => setDeleting(visit)}
              activeAdministrators={activeAdministrators}
              visitById={visitById}
              onJumpToVisit={jumpToVisit}
            />
          ))}
        </div>
      )}

      {editing && (
        <LicensingVisitDialog
          open
          facilityId={facilityId}
          visit={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey });
            qc.invalidateQueries({ queryKey: ["facility-ops", "licensing-summary", facilityId] });
            setEditing(null);
          }}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this licensing visit?"
        description="The visit and every allegation, deficiency and penalty recorded under it will be permanently removed."
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        busy={deleteMutation.isPending}
      />
    </div>
  );
}

function VisitRow({
  visit, facilityId, hasFacilityDocuments, today, expanded, onToggle, onEdit, onDelete,
  activeAdministrators, visitById, onJumpToVisit,
}) {
  const openDeficiencies = visit.deficiencies.filter(d => d.status === "open").length;
  const unpaidPenalties = visit.penalties.filter(p => !p.paid).length;

  const adminMismatch =
    !!visit.administrator_of_record &&
    !activeAdministrators.some(name => namesMatch(name, visit.administrator_of_record));

  return (
    <div id={`licensing-visit-${visit.id}`} className="border border-border rounded-lg overflow-hidden">
      <div
        id={recordAnchorId(visit.id)}
        className="flex items-start gap-3 p-3 cursor-pointer hover:bg-muted/30"
        onClick={onToggle}
      >
        <div className="text-muted-foreground pt-0.5">
          {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{fmtDate(visit.visit_date)}</span>
            <span className="text-sm">{humanize(visit.visit_type)}</span>
            {visit.form_type && <ToneBadge tone="grey">{visit.form_type}</ToneBadge>}
            <ToneBadge tone={visit.announced ? "blue" : "grey"}>
              {visit.announced ? "Announced" : "Unannounced"}
            </ToneBadge>
            {visit.outcome && (
              <ToneBadge tone={OUTCOME_TONE[visit.outcome] || "grey"}>{humanize(visit.outcome)}</ToneBadge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs text-muted-foreground">
            <span>LPA: {text(visit.lpa_name)}</span>
            <span>{visit.allegations.length} allegation{visit.allegations.length === 1 ? "" : "s"}</span>
            <span className={openDeficiencies > 0 ? "text-red-600 font-medium" : ""}>
              {openDeficiencies} open deficienc{openDeficiencies === 1 ? "y" : "ies"}
            </span>
            <span className={unpaidPenalties > 0 ? "text-red-600 font-medium" : ""}>
              {unpaidPenalties} unpaid penalt{unpaidPenalties === 1 ? "y" : "ies"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit" onClick={onEdit}>
            <Pencil className="w-3.5 h-3.5" />
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Delete" onClick={onDelete}>
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-border bg-muted/20 p-4 space-y-5">
          {adminMismatch && (
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 p-3">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
              <div className="text-sm">
                <p className="font-medium text-amber-800 dark:text-amber-300">
                  CCLD administrator of record does not match the CRM association list.
                </p>
                <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">
                  Visit lists <span className="font-medium">{visit.administrator_of_record}</span>.
                  {activeAdministrators.length
                    ? ` Active administrator association${activeAdministrators.length === 1 ? "" : "s"}: ${activeAdministrators.join(", ")}.`
                    : " No active administrator association is recorded for this home."}
                </p>
              </div>
            </div>
          )}

          <Section title="Header">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <DetailItem label="Complaint control #">{text(visit.complaint_control_number)}</DetailItem>
              <DetailItem label="Complaint received">{fmtDate(visit.complaint_received_date)}</DetailItem>
              <DetailItem label="CCLD facility #">{text(visit.ccld_facility_number)}</DetailItem>
              <DetailItem label="Administrator of record">{text(visit.administrator_of_record)}</DetailItem>
              <DetailItem label="Capacity at visit">{text(visit.capacity_at_visit)}</DetailItem>
              <DetailItem label="Census at visit">{text(visit.census_at_visit)}</DetailItem>
              <DetailItem label="Met with">{text(visit.met_with)}</DetailItem>
              <DetailItem label="Time">
                {visit.time_began || visit.time_completed
                  ? `${fmtTime(visit.time_began)} – ${fmtTime(visit.time_completed)}`
                  : "—"}
              </DetailItem>
              <DetailItem label="LPA">
                {text(visit.lpa_name)}
                {visit.lpa_phone && <span className="block text-xs text-muted-foreground">{visit.lpa_phone}</span>}
              </DetailItem>
              <DetailItem label="Supervisor">
                {text(visit.supervisor_name)}
                {visit.supervisor_phone && <span className="block text-xs text-muted-foreground">{visit.supervisor_phone}</span>}
              </DetailItem>
              <DetailItem label="Regional office">{text(visit.regional_office)}</DetailItem>
              <DetailItem label="Est. days to completion">{text(visit.estimated_days_to_completion)}</DetailItem>
              <DetailItem label="Facility rep signature">
                {text(visit.facility_rep_signature_name)}
                {visit.facility_rep_signature_date && (
                  <span className="block text-xs text-muted-foreground">
                    {fmtDate(visit.facility_rep_signature_date)}
                  </span>
                )}
              </DetailItem>
              <DetailItem label="Internal status">{text(humanize(visit.internal_status))}</DetailItem>
              <DetailItem label="Next action">
                {text(visit.next_action)}
                {visit.next_action_due_date && (
                  <span className="block text-xs text-muted-foreground">
                    due {fmtDate(visit.next_action_due_date)}
                  </span>
                )}
              </DetailItem>
            </div>
          </Section>

          {visit.narrative && (
            <Section title="Narrative">
              <Narrative text={visit.narrative} />
            </Section>
          )}

          <Section title={`Allegations (${visit.allegations.length})`}>
            {visit.allegations.length === 0 ? (
              <p className="text-sm text-muted-foreground">None recorded.</p>
            ) : (
              <ol className="space-y-3">
                {visit.allegations.map((a, i) => (
                  <li key={a.id} className="flex gap-3">
                    <span className="text-sm font-semibold text-muted-foreground shrink-0 w-6">
                      {a.allegation_number || i + 1}.
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm whitespace-pre-wrap">{a.allegation_text}</p>
                        {a.finding && (
                          <ToneBadge tone={FINDING_TONE[a.finding] || "grey"} className="shrink-0">
                            {humanize(a.finding)}
                          </ToneBadge>
                        )}
                      </div>
                      {a.finding_notes && (
                        <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">{a.finding_notes}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Section>

          <Section title={`Deficiencies (${visit.deficiencies.length})`}>
            {visit.deficiencies.length === 0 ? (
              <p className="text-sm text-muted-foreground">None cited.</p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {visit.deficiencies.map(d => (
                  <DeficiencyCard
                    key={d.id}
                    deficiency={d}
                    today={today}
                    clearedByVisit={d.cleared_by_visit_id ? visitById.get(d.cleared_by_visit_id) : null}
                    onJumpToVisit={onJumpToVisit}
                  />
                ))}
              </div>
            )}
          </Section>

          <Section title={`Penalties (${visit.penalties.length})`}>
            {visit.penalties.length === 0 ? (
              <p className="text-sm text-muted-foreground">None assessed.</p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {visit.penalties.map(p => <PenaltyCard key={p.id} penalty={p} />)}
              </div>
            )}
          </Section>

          <FacilityDocuments
            facilityId={facilityId}
            entityType="licensing_visit"
            entityId={visit.id}
            title="Visit documents"
          />

          {/* Legacy scans written to facility_licensing_visit.document_urls before
              this visit's documents moved to facility_document. Hidden once the
              visit has facility_document rows, which take precedence. */}
          {!hasFacilityDocuments && (visit.document_urls || []).length > 0 && (
            <Section title={`Earlier uploads (${visit.document_urls.length})`}>
              <DocumentThumbnails urls={visit.document_urls} />
            </Section>
          )}

          {visit.notes && (
            <Section title="Notes">
              <p className="text-sm whitespace-pre-wrap">{visit.notes}</p>
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ title, children }) {
  return (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">{title}</h4>
      {children}
    </div>
  );
}

/** Full narrative text, line breaks preserved, collapsed past six lines. */
function Narrative({ text: body }) {
  const [open, setOpen] = useState(false);
  const lines = String(body).split("\n");
  const isLong = lines.length > 6;
  const shown = open || !isLong ? body : lines.slice(0, 6).join("\n");

  return (
    <div>
      <p className="text-sm whitespace-pre-wrap">{shown}{!open && isLong ? "…" : ""}</p>
      {isLong && (
        <Button variant="link" size="sm" className="h-auto p-0 mt-1 text-xs" onClick={() => setOpen(o => !o)}>
          {open ? "Show less" : `Show all ${lines.length} lines`}
        </Button>
      )}
    </div>
  );
}

function DeficiencyCard({ deficiency: d, today, clearedByVisit, onJumpToVisit }) {
  const due = daysUntil(d.poc_due_date, today);
  const overdue = d.status === "open" && due !== null && due < 0;
  const dueSoon = d.status === "open" && due !== null && due >= 0 && due <= POC_WARNING_DAYS;

  const tone = overdue
    ? "border-red-300 bg-red-50 dark:bg-red-950/20 dark:border-red-900"
    : dueSoon
      ? "border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900"
      : "border-border bg-background";

  return (
    <div className={`border rounded-lg p-3 space-y-2 ${tone}`}>
      <div className="flex flex-wrap items-center gap-2">
        {d.deficiency_type && <ToneBadge tone="grey">{humanize(d.deficiency_type)}</ToneBadge>}
        <ToneBadge tone={DEFICIENCY_STATUS_TONE[d.status] || "grey"}>{humanize(d.status)}</ToneBadge>
        {d.is_repeat_violation && (
          <ToneBadge tone="red">
            REPEAT{d.prior_citation_date ? ` · ${fmtDate(d.prior_citation_date)}` : ""}
          </ToneBadge>
        )}
        {overdue && <ToneBadge tone="red" icon={AlertTriangle}>POC OVERDUE</ToneBadge>}
        {dueSoon && <ToneBadge tone="amber">POC due in {due}d</ToneBadge>}
      </div>

      <div>
        <p className="text-sm font-medium">{text(d.section_cited, "Section not cited")}</p>
        {d.regulation_title && <p className="text-xs text-muted-foreground">{d.regulation_title}</p>}
      </div>

      {d.deficiency_text && <p className="text-sm whitespace-pre-wrap">{d.deficiency_text}</p>}

      {d.poc_text && (
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80">Plan of correction</p>
          <p className="text-sm whitespace-pre-wrap">{d.poc_text}</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
        <span>POC due: {fmtDate(d.poc_due_date)}</span>
        <span>POC submitted: {fmtDate(d.date_poc_submitted)}</span>
        <span>Cleared: {fmtDate(d.date_cleared)}</span>
        {clearedByVisit && (
          <button
            type="button"
            className="text-blue-600 hover:underline text-left"
            onClick={() => onJumpToVisit(clearedByVisit.id)}
          >
            Cleared by {fmtDate(clearedByVisit.visit_date)} visit
          </button>
        )}
      </div>

      {d.notes && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{d.notes}</p>}
    </div>
  );
}

function PenaltyCard({ penalty: p }) {
  const tone = p.paid
    ? "border-border bg-background"
    : "border-red-300 bg-red-50 dark:bg-red-950/20 dark:border-red-900";

  return (
    <div className={`border rounded-lg p-3 space-y-2 ${tone}`}>
      <div className="flex flex-wrap items-center gap-2">
        <ToneBadge tone="grey">{humanize(p.penalty_basis)}</ToneBadge>
        {p.paid
          ? <ToneBadge tone="green">Paid{p.paid_date ? ` ${fmtDate(p.paid_date)}` : ""}</ToneBadge>
          : <ToneBadge tone="red">Unpaid</ToneBadge>}
        {p.appealed && (
          <ToneBadge tone="amber">
            Appealed{p.appeal_outcome ? ` · ${humanize(p.appeal_outcome)}` : ""}
          </ToneBadge>
        )}
        {p.is_continuation && <ToneBadge tone="grey">Continuation</ToneBadge>}
      </div>

      <p className="text-sm">
        <span className="font-semibold">{fmtMoney(p.total_amount)}</span>
        {(p.rate_per_day || p.number_of_days) && (
          <span className="text-muted-foreground">
            {" "}({fmtMoney(p.rate_per_day)}/day × {text(p.number_of_days, "?")} days)
          </span>
        )}
      </p>

      <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
        <span>Assessed: {fmtDate(p.assessed_date)}</span>
        <span>Prior report: {fmtDate(p.prior_report_date)}</span>
        {p.section_cited && <span>Section: {p.section_cited}</span>}
        {p.payment_reference && <span>Ref: {p.payment_reference}</span>}
        {(p.daily_penalty_start_date || p.daily_penalty_end_date) && (
          <span className="col-span-2">
            Daily penalty: {fmtDate(p.daily_penalty_start_date)} – {fmtDate(p.daily_penalty_end_date)}
          </span>
        )}
      </div>

      {p.notes && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{p.notes}</p>}
    </div>
  );
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp)(\?|$)/i;

/**
 * Legacy document_urls tiles. Those URLs were written by getPublicUrl() before
 * facility-documents became a private bucket, so each one is re-signed here —
 * an unsigned link into a private bucket just 400s.
 */
function DocumentThumbnails({ urls }) {
  const [hrefs, setHrefs] = useState(urls);

  useEffect(() => {
    let cancelled = false;
    Promise.all(urls.map(async (url) => {
      const path = legacyStoragePathFromUrl(url);
      if (!path) return url;
      try {
        return (await getSignedUrlForPath(path)) || url;
      } catch {
        return url;
      }
    })).then(resolved => { if (!cancelled) setHrefs(resolved); });
    return () => { cancelled = true; };
  }, [urls]);

  return (
    <div className="flex flex-wrap gap-3">
      {urls.map((url, i) => {
        const name = decodeURIComponent(String(url).split("/").pop().split("?")[0] || `Document ${i + 1}`);
        const isImage = IMAGE_EXT.test(url);
        const href = hrefs[i] || url;
        return (
          <a
            key={`${url}-${i}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="w-28 border border-border rounded-md overflow-hidden hover:border-primary transition-colors bg-background"
            title={name}
          >
            <div className="h-20 flex items-center justify-center bg-muted/40">
              {isImage ? (
                <img src={href} alt={name} className="h-20 w-full object-cover" loading="lazy" />
              ) : (
                <FileText className="w-7 h-7 text-muted-foreground" />
              )}
            </div>
            <p className="text-[10px] px-1.5 py-1 truncate text-muted-foreground">{name}</p>
          </a>
        );
      })}
    </div>
  );
}
