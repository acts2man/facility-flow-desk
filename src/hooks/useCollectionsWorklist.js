import { listAll, filterAll } from "@/lib/paginatedFetch";
import { useMemo, useCallback, useEffect, useRef } from "react";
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
} from "@/lib/collectionsWorklist";
import {
  buildRecipientGroups,
  ungroupedOpenItems,
  groupsWithTotalMismatch,
} from "@/lib/collectionsGroups";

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

  // ── Recipient groups ─────────────────────────────────────────────────────
  // The grouping rule lives in `get_collections_worklist_groups()`: by billing
  // email where one resolves (deliberately across LLC boundaries — one inbox is
  // one conversation), by PAYER where none does, matched case-insensitively.
  // Nothing on the client re-derives any of that; this is a read.
  //
  // The RPC returns only rows with an open collection case, so batch actions and
  // hand-delivered invoices with no case are absent by design and are surfaced
  // separately as ungrouped work.
  // MEMBERSHIP IS DELIBERATELY STABLE THROUGH THE DAY.
  // The RPC only returns rows with `status = 'open'`, so refetching it after a
  // completion would silently drop the item that was just ticked out of its
  // group — the group would shrink instead of reading "3 of 5 done", and a
  // fully-worked group would vanish rather than showing done. Item STATUS comes
  // from the worklist-rows query above (which does refetch), so a group's
  // members update live while the membership itself holds.
  //
  // The one thing that legitimately changes membership is the sweep writing new
  // rows, which changes the set of row IDS — the effect below watches for
  // exactly that and refetches then.
  const groupsQuery = useQuery({
    queryKey: ["collections-worklist-groups", today],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_collections_worklist_groups", {
        p_work_date: today,
      });
      if (error) throw error;
      return data || [];
    },
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const rowIdKey = useMemo(() => rows.map((r) => r.id).sort().join(","), [rows]);
  const lastRowIdKey = useRef(null);
  useEffect(() => {
    if (lastRowIdKey.current !== null && lastRowIdKey.current !== rowIdKey) {
      qc.invalidateQueries({ queryKey: ["collections-worklist-groups"] });
    }
    lastRowIdKey.current = rowIdKey;
  }, [rowIdKey, qc]);

  // ── Supporting records ───────────────────────────────────────────────────
  const casesQuery = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => filterAll("CollectionCase", {}, "-last_activity_at"),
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
    queryFn: () => listAll("PromiseToPay", "-promise_date"),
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
  const completedItems = useMemo(() => items.filter((i) => i.status === "done"), [items]);
  const deferredItems = useMemo(() => items.filter((i) => i.status === "deferred"), [items]);

  // Groups, reconciled against the items actually on the day's list. See
  // lib/collectionsGroups: the RPC can place ONE item in two groups when a
  // resident has two live billing_profile rows for one payer, so each item is
  // claimed exactly once and every group total is recomputed from what it holds.
  const grouping = useMemo(
    () => buildRecipientGroups(groupsQuery.data || [], items, { llcByCode }),
    [groupsQuery.data, items, llcByCode]
  );
  const ungrouped = useMemo(
    () => ungroupedOpenItems(items, grouping.groupedItemIds),
    [items, grouping.groupedItemIds]
  );
  const groupByItemId = useMemo(() => {
    const map = {};
    for (const g of grouping.groups) for (const id of g.itemIds) map[id] = g;
    return map;
  }, [grouping.groups]);
  const groupTotalMismatches = useMemo(
    () => groupsWithTotalMismatch(grouping.groups),
    [grouping.groups]
  );

  const mastercareCadence = cadenceByTrack[TRACK_MASTERCARE] || null;
  const isMastercareDay = isWeeklyReportDay(mastercareCadence, today);

  // ── Completion ───────────────────────────────────────────────────────────
  // One mutation for every completion control: a row's own checkbox, a section
  // "mark all", and the close-out that follows a logged contact or a bulk
  // update. `completed_by` is the auth uid, which is what the column stores.
  // Reopening is a direct update (the database clears how it closed). Closing
  // goes through collections_worklist_close(): an item closes only when an
  // attempt was logged on that account since the item's day, or with a stated
  // reason. Items with neither come back as `needsAttempt` and stay open.
  const setStatus = useMutation({
    mutationFn: async ({ rowIds, status, reason = null, note = null }) => {
      const ids = Array.from(new Set((rowIds || []).filter(Boolean)));
      if (ids.length === 0) return { updated: 0, needsAttempt: [] };

      if (status === "done") {
        let updated = 0;
        const needsAttempt = [];
        for (const batch of chunk(ids, ID_BATCH)) {
          const { data, error } = await supabase.rpc("collections_worklist_close", {
            p_row_ids: batch,
            p_reason: reason,
            p_note: note,
          });
          if (error) throw error;
          updated += Number(data?.closed_worked || 0) + Number(data?.closed_with_reason || 0);
          for (const id of data?.needs_attempt || []) needsAttempt.push(id);
        }
        return { updated, needsAttempt };
      }

      let updated = 0;
      for (const batch of chunk(ids, ID_BATCH)) {
        const { data, error } = await supabase
          .from("collections_worklist_item")
          .update({ status, completed_at: null, completed_by: null })
          .in("id", batch)
          .select("id");
        if (error) throw error;
        updated += (data || []).length;
      }
      return { updated, needsAttempt: [] };
    },
    onSuccess: () => {
      // NOT the groups query: its membership is status-scoped server-side, so
      // refetching here would drop the item just ticked out of its group. The
      // rows query below carries the new status into the group's members.
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
      qc.invalidateQueries({ queryKey: ["collector-day"] });
    },
  });

  // Every completion call resolves, never rejects: several call sites fire it
  // without awaiting and a rejected promise there is an unhandled rejection,
  // not a message anyone reads. The failure is reported through
  // `completionError` instead, and the next refetch shows the row still open.
  const runStatus = useCallback(
    async (rowIds, status, reason = null, note = null) => {
      try {
        return await setStatus.mutateAsync({ rowIds, status, reason, note });
      } catch (err) {
        return { updated: 0, needsAttempt: [], error: err };
      }
    },
    [setStatus]
  );

  /** Close items that were worked. Returns { needsAttempt: [rowId] } for the rest. */
  const markDone = useCallback((rowIds) => runStatus(rowIds, "done"), [runStatus]);
  /** Close items where nothing was needed, with one of COLLECTIONS_SKIP_REASONS. */
  const closeWithReason = useCallback(
    (rowIds, reason, note) => runStatus(rowIds, "done", reason, note || null),
    [runStatus]
  );
  const markOpen = useCallback((rowIds) => runStatus(rowIds, "open"), [runStatus]);
  /** Close out the open rows belonging to these collection cases. */
  const markDoneForCases = useCallback(
    (caseIds) => {
      const ids = rowIdsForCases(items, caseIds);
      if (ids.length === 0) return Promise.resolve({ updated: 0, needsAttempt: [] });
      return runStatus(ids, "done");
    },
    [items, runStatus]
  );

  const isLoading =
    worklistQuery.isLoading ||
    groupsQuery.isLoading ||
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
    // Recipient grouping
    groups: grouping.groups,
    groupByItemId,
    ungroupedItems: ungrouped,
    groupDuplicatesDropped: grouping.duplicatesDropped,
    groupDuplicateItemIds: grouping.duplicateItemIds,
    groupTotalMismatches,
    groupsError: groupsQuery.error || null,
    completedItems,
    deferredItems,
    hasRowsToday: rows.length > 0,
    // Completion
    markDone,
    closeWithReason,
    markOpen,
    markDoneForCases,
    isSavingCompletion: setStatus.isPending,
    completionError: setStatus.error || null,
  };
}
