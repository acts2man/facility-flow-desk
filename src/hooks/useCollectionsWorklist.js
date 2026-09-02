import { useMemo, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";
import { indexCadenceByTrack, isWeeklyReportDay, TRACK_MASTERCARE } from "@/lib/collectionsCadence";
import {
  buildWorklistItems,
  groupBySection,
  worklistProgress,
  rowIdsForCases,
  compareWorklistItems,
} from "@/lib/collectionsWorklist";
import { buildRecipientGroups } from "@/lib/collectionsGroups";

/**
 * useCollectionsWorklist — every read behind "Today in collections".
 *
 * THE LIST COMES FROM THE DATABASE, NOT FROM HERE
 * `build_collections_worklist()` runs the ladders in Postgres and writes today's
 * work into `collections_worklist_item`. This hook reads that table for
 * `work_date = todayLA()` and resolves what each row points at. It does not
 * score cases, does not compute cadence dates, and has NO fallback: if the sweep
 * wrote nothing for today, the day is empty and the screen says so. (The
 * previous client-side scoring pass disagreed with the sweep — 111 items against
 * 54 — because it re-surfaced a case every day once it was past its cadence date
 * and never released it.)
 *
 * WHAT IS STILL LOADED, AND WHY
 * The worklist rows carry ids, not names. Cases, residents, payer aliases,
 * facilities, LLCs and PTPs are loaded so a row can render a resident, a payer
 * and a track label; `collections_cadence` supplies the track LABELS. The open
 * case list is also what the legacy "View all cases" grid and the page KPIs read,
 * so it is fetched once here and shared.
 *
 * Query keys are shared with the rest of the Collections workspace
 * (["collection-cases","all"], ["all-ptps"]) so a logged contact invalidating
 * those refreshes the worklist too.
 */

/** Supabase `.in()` batch size — keeps the generated GET URL well inside limits. */
const ID_BATCH = 60;

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Fetch rows by id in batches, selecting `columns`. */
async function fetchByIds(table, columns, ids) {
  if (!ids.length) return [];
  const rows = [];
  for (const batch of chunk(ids, ID_BATCH)) {
    const { data, error } = await supabase.from(table).select(columns).in("id", batch);
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}

export function useCollectionsWorklist() {
  const today = todayLA();
  const qc = useQueryClient();

  // ── The day's work, exactly as the sweep wrote it ────────────────────────
  // Every status is fetched, not just 'open': the progress bar counts done
  // against total for today, and a completed row has to stay visible (and
  // reversible) rather than vanishing the moment it is ticked.
  const worklistQuery = useQuery({
    queryKey: ["collections-worklist", today],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("collections_worklist_item")
        .select(
          "id, work_date, collection_case_id, invoice_id, track, reason, reason_detail, days_offset, amount, section, status, completed_at, completed_by, created_at"
        )
        .eq("work_date", today)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data || [];
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  const rows = useMemo(() => worklistQuery.data || [], [worklistQuery.data]);

  // ── Recipient grouping ───────────────────────────────────────────────────
  // `get_collections_worklist_groups()` resolves each open item's RECIPIENT —
  // delivery email, then billing profile, then payer alias, with a known
  // `billing_org` domain merging several addresses into one organisation — and
  // returns the membership as `worklist_item_ids`.
  //
  // THE KEY IS THE SET OF ROW IDS, NOT THE ROWS. The RPC only returns
  // `status = 'open'` items, so refetching it after a completion would drop the
  // item just ticked OUT of its group: the group would silently shrink instead
  // of reading "3 of 5 done", and a fully-worked group would vanish rather than
  // showing as done. Membership therefore holds steady through the day and only
  // changes when a new sweep writes different rows; the STATUSES come from the
  // rows query above, which does refetch.
  const rowIdKey = useMemo(() => rows.map((r) => r.id).sort().join(","), [rows]);

  const groupsQuery = useQuery({
    queryKey: ["collections-worklist-groups", today, rowIdKey],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_collections_worklist_groups", {
        p_work_date: today,
      });
      if (error) throw error;
      return data || [];
    },
    enabled: rows.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  // ── Supporting records ───────────────────────────────────────────────────
  const casesQuery = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => base44.entities.CollectionCase.filter({}, "-last_activity_at", 500),
    staleTime: 30_000,
  });

  const openCases = useMemo(
    () => (casesQuery.data || []).filter((c) => c.status !== "closed"),
    [casesQuery.data]
  );

  // Cadence configuration — the source of the track LABELS ("MasterCare", not
  // "mastercare"). RLS restricts this table to finance roles, so a reader
  // without finance access gets [] and rows fall back to the raw track key.
  const cadenceQuery = useQuery({
    queryKey: ["collections-cadence"],
    queryFn: () => base44.entities.CollectionsCadence.list("sort_order", 50),
    staleTime: 10 * 60 * 1000,
  });

  const aliasQuery = useQuery({
    queryKey: ["payer-aliases", "collections"],
    queryFn: () => base44.entities.PayerAlias.list("alias", 500),
    staleTime: 10 * 60 * 1000,
  });

  const llcQuery = useQuery({
    queryKey: ["llcs", "collections"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 10 * 60 * 1000,
  });

  const facilityQuery = useQuery({
    queryKey: ["facilities", "collections"],
    queryFn: () => base44.entities.Facility.list("home_number", 200),
    staleTime: 10 * 60 * 1000,
  });

  const ptpQuery = useQuery({
    queryKey: ["all-ptps"],
    queryFn: () => base44.entities.PromiseToPay.list("-promise_date", 1000),
    staleTime: 30_000,
  });

  // Invoices named directly by a worklist row. `pre_due_manual` rows point at
  // ONE hand-delivered invoice and may carry no case at all, so the invoice is
  // the only place the resident can come from.
  const rowInvoiceIds = useMemo(
    () => Array.from(new Set(rows.map((r) => r.invoice_id).filter(Boolean))),
    [rows]
  );

  const invoiceQuery = useQuery({
    queryKey: ["collections-worklist-invoices", today, rowInvoiceIds.join(",")],
    queryFn: () =>
      fetchByIds(
        "accounting_invoice",
        "id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end, balance, total, status, invoice_type, terms, delivery_status",
        rowInvoiceIds
      ),
    enabled: rowInvoiceIds.length > 0,
    staleTime: 60_000,
  });

  // Residents behind the day's rows, from either side of the join.
  const caseById = useMemo(
    () => Object.fromEntries((casesQuery.data || []).map((c) => [c.id, c])),
    [casesQuery.data]
  );
  const invoiceById = useMemo(
    () => Object.fromEntries((invoiceQuery.data || []).map((i) => [i.id, i])),
    [invoiceQuery.data]
  );

  const residentIds = useMemo(() => {
    const ids = new Set();
    for (const r of rows) {
      const rid =
        (r.collection_case_id && caseById[r.collection_case_id]?.resident_id) ||
        (r.invoice_id && invoiceById[r.invoice_id]?.resident_id) ||
        null;
      if (rid) ids.add(rid);
    }
    // The legacy grid lists every open case, so its residents are needed too.
    for (const c of openCases) if (c.resident_id) ids.add(c.resident_id);
    return Array.from(ids);
  }, [rows, caseById, invoiceById, openCases]);

  const residentQuery = useQuery({
    queryKey: ["collections-residents", residentIds.length],
    queryFn: () => base44.entities.Resident.filter({ id: { $in: residentIds } }),
    enabled: residentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  // ── Lookup maps ──────────────────────────────────────────────────────────
  const aliasById = useMemo(
    () => Object.fromEntries((aliasQuery.data || []).map((a) => [a.id, a])),
    [aliasQuery.data]
  );
  const residentMap = useMemo(
    () => Object.fromEntries((residentQuery.data || []).map((r) => [r.id, r])),
    [residentQuery.data]
  );
  const facilityMap = useMemo(
    () => Object.fromEntries((facilityQuery.data || []).map((f) => [f.id, f])),
    [facilityQuery.data]
  );
  // Keyed by the TEXT llc_id code ("LLC-0007") — the value every finance row
  // carries — not by the uuid primary key.
  const llcByCode = useMemo(
    () => Object.fromEntries((llcQuery.data || []).filter((l) => l.llc_id).map((l) => [l.llc_id, l])),
    [llcQuery.data]
  );

  const cadenceByTrack = useMemo(
    () => indexCadenceByTrack(cadenceQuery.data || []),
    [cadenceQuery.data]
  );

  const ptpsByCase = useMemo(() => {
    const map = {};
    for (const p of ptpQuery.data || []) {
      if (!p.collection_case_id) continue;
      (map[p.collection_case_id] ||= []).push(p);
    }
    return map;
  }, [ptpQuery.data]);

  // ── Items + sections ─────────────────────────────────────────────────────
  const items = useMemo(
    () =>
      buildWorklistItems(rows, {
        caseById,
        invoiceById,
        residentById: residentMap,
        aliasById,
        cadenceByTrack,
        ptpsByCase,
        today,
      }),
    [rows, caseById, invoiceById, residentMap, aliasById, cadenceByTrack, ptpsByCase, today]
  );

  const sections = useMemo(() => groupBySection(items), [items]);
  const progress = useMemo(() => worklistProgress(items), [items]);

  // Members are handed over in the flat list's own order, so expanding a group
  // shows the same rows in the same order the ungrouped view would.
  const orderedItems = useMemo(() => [...items].sort(compareWorklistItems), [items]);

  const grouping = useMemo(
    () => buildRecipientGroups(groupsQuery.data || [], orderedItems),
    [groupsQuery.data, orderedItems]
  );

  // A done row is rendered inside its group, so listing it under "Completed
  // today" as well would show the same unit of work twice. In grouped view that
  // band carries only what no group claimed.
  const completedItems = useMemo(() => items.filter((i) => i.status === "done"), [items]);
  const completedUngroupedItems = useMemo(
    () => completedItems.filter((i) => !grouping.claimedIds.has(i.id)),
    [completedItems, grouping]
  );
  const deferredItems = useMemo(() => items.filter((i) => i.status === "deferred"), [items]);

  const mastercareCadence = cadenceByTrack[TRACK_MASTERCARE] || null;
  const isMastercareDay = isWeeklyReportDay(mastercareCadence, today);

  // ── Completion ───────────────────────────────────────────────────────────
  // One mutation for every completion control: a row's own checkbox, a section
  // "mark all", and the close-out that follows a logged contact or a bulk
  // update. `completed_by` is the auth uid, which is what the column stores.
  const setStatus = useMutation({
    mutationFn: async ({ rowIds, status }) => {
      const ids = Array.from(new Set((rowIds || []).filter(Boolean)));
      if (ids.length === 0) return { updated: 0 };

      let completedBy = null;
      if (status === "done") {
        try {
          const { data } = await supabase.auth.getUser();
          completedBy = data?.user?.id ?? null;
        } catch {
          completedBy = null;
        }
      }

      const patch =
        status === "done"
          ? { status: "done", completed_at: new Date().toISOString(), completed_by: completedBy }
          : { status, completed_at: null, completed_by: null };

      let updated = 0;
      for (const batch of chunk(ids, ID_BATCH)) {
        const { data, error } = await supabase
          .from("collections_worklist_item")
          .update(patch)
          .in("id", batch)
          .select("id");
        if (error) throw error;
        updated += (data || []).length;
      }
      return { updated };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
    },
  });

  // Every completion call resolves, never rejects: several call sites fire it
  // without awaiting (a row checkbox, the auto-batch close-out) and a rejected
  // promise there is an unhandled rejection, not a message anyone reads. The
  // failure is reported through `completionError` instead, and the next refetch
  // shows the row still open — which is the truth.
  const runStatus = useCallback(
    async (rowIds, status) => {
      try {
        return await setStatus.mutateAsync({ rowIds, status });
      } catch (err) {
        return { updated: 0, error: err };
      }
    },
    [setStatus]
  );

  const markDone = useCallback((rowIds) => runStatus(rowIds, "done"), [runStatus]);
  const markOpen = useCallback((rowIds) => runStatus(rowIds, "open"), [runStatus]);
  /** Close out the open rows belonging to these collection cases. */
  const markDoneForCases = useCallback(
    (caseIds) => {
      const ids = rowIdsForCases(items, caseIds);
      if (ids.length === 0) return Promise.resolve({ updated: 0 });
      return runStatus(ids, "done");
    },
    [items, runStatus]
  );

  const isLoading =
    worklistQuery.isLoading ||
    casesQuery.isLoading ||
    cadenceQuery.isLoading ||
    aliasQuery.isLoading ||
    (rowInvoiceIds.length > 0 && invoiceQuery.isLoading) ||
    (residentIds.length > 0 && residentQuery.isLoading);

  const error =
    worklistQuery.error ||
    casesQuery.error ||
    aliasQuery.error ||
    invoiceQuery.error ||
    residentQuery.error ||
    null;

  return {
    today,
    isLoading,
    error,
    // Raw collections, still needed by the legacy full-case grid and the KPIs.
    openCases,
    allPTPs: ptpQuery.data || [],
    ptpsByCase,
    // Lookups
    residentMap,
    facilityMap,
    llcByCode,
    aliasById,
    // Cadence (labels only — the ladders live in Postgres)
    cadenceRows: cadenceQuery.data || [],
    cadenceByTrack,
    cadenceConfigured: Object.keys(cadenceByTrack).length > 0,
    mastercareCadence,
    isMastercareDay,
    // Worklist
    rows,
    items,
    sections,
    progress,
    completedItems,
    completedUngroupedItems,
    deferredItems,
    hasRowsToday: rows.length > 0,
    // Recipient groups. `groupsError` is deliberately NOT folded into `error`:
    // a failed grouping call must not blank a worklist that loaded fine — the
    // screen falls back to the flat list and says why.
    recipientGroups: grouping.groups,
    ungroupedItems: grouping.ungrouped,
    groupsMergedAway: grouping.mergedAwayCount,
    duplicateGroupClaims: grouping.duplicateClaimCount,
    groupsLoading: rows.length > 0 && groupsQuery.isLoading,
    groupsError: groupsQuery.error || null,
    // Completion
    markDone,
    markOpen,
    markDoneForCases,
    isSavingCompletion: setStatus.isPending,
    completionError: setStatus.error || null,
  };
}
