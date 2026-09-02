import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";
import {
  buildWorklistItem,
  indexCadenceByTrack,
  partitionWorklist,
  worklistProgress,
  isWeeklyReportDay,
  TRACK_MASTERCARE,
} from "@/lib/collectionsCadence";

/**
 * useCollectionsWorklist — every read behind "Today in collections", assembled
 * once and shared by the worklist, the MasterCare rollup and the legacy grid.
 *
 * WHY ONE HOOK AND NOT A QUERY PER ROW
 * Deciding whether a case is due today needs its invoices' collections due
 * dates, which the `get_collection_case_invoices` RPC returns one case at a
 * time. ~150 open cases would mean ~150 round trips on every render of the
 * default screen. So the sectioning pass reads the unpaid invoices for all
 * worklist residents in ONE query and dates them with
 * `collectionsDueDateOf()`, which mirrors the RPC's own expression.
 *
 * The RPC is still the authority for what an operator SEES: expanding a row
 * loads that case's invoice list through useCollectionCaseInvoices, exactly as
 * the case-detail pane does. The bulk pass decides ordering; the RPC decides
 * the numbers on screen.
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

export function useCollectionsWorklist() {
  const today = todayLA();

  const casesQuery = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => base44.entities.CollectionCase.filter({}, "-last_activity_at", 500),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  const openCases = useMemo(
    () => (casesQuery.data || []).filter((c) => c.status !== "closed"),
    [casesQuery.data]
  );

  // Cadence configuration. RLS restricts this table to finance roles, so a
  // reader without finance access gets [] rather than an error — the UI treats
  // an empty cadence set as "unconfigured" and says so instead of silently
  // scheduling everything on a made-up ladder.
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

  const residentIds = useMemo(
    () => Array.from(new Set(openCases.map((c) => c.resident_id).filter(Boolean))),
    [openCases]
  );

  const residentQuery = useQuery({
    queryKey: ["collections-residents", residentIds.length],
    queryFn: async () => {
      if (residentIds.length === 0) return [];
      return base44.entities.Resident.filter({ id: { $in: residentIds } });
    },
    enabled: residentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const ptpQuery = useQuery({
    queryKey: ["all-ptps"],
    queryFn: () => base44.entities.PromiseToPay.list("-promise_date", 1000),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  // Invoices carrying a balance for every resident on the worklist. Only the
  // columns the cadence pass reads — this is a hot query on the default screen.
  //
  // `balance > 0` is the ONLY server-side narrowing. Status, credit memos, soft
  // deletes and collections holds are all decided by isWorkableInvoice() so the
  // predicate lives in exactly one place; a `not.in` on status would also drop
  // any future NULL-status row, since NOT (null IN (...)) is null in SQL. The
  // difference is a handful of rows (420 fetched vs 414 kept today).
  //
  // Batched by resident id: PostgREST caps a response at 1000 rows, and ~60
  // residents' invoices is nowhere near it.
  const invoiceQuery = useQuery({
    queryKey: ["accounting-invoices", "collections-worklist", residentIds.length],
    queryFn: async () => {
      if (residentIds.length === 0) return [];
      const rows = [];
      for (const ids of chunk(residentIds, ID_BATCH)) {
        const { data, error } = await supabase
          .from("accounting_invoice")
          .select(
            "id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end, balance, total, status, invoice_type, terms, is_soft_deleted, collections_hold_until"
          )
          .in("resident_id", ids)
          .gt("balance", 0);
        if (error) throw error;
        rows.push(...(data || []));
      }
      return rows;
    },
    enabled: residentIds.length > 0,
    staleTime: 60_000,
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

  const invoicesByResident = useMemo(() => {
    const map = {};
    for (const inv of invoiceQuery.data || []) {
      if (!inv.resident_id) continue;
      (map[inv.resident_id] ||= []).push(inv);
    }
    return map;
  }, [invoiceQuery.data]);

  // ── Items + sections ─────────────────────────────────────────────────────
  const items = useMemo(
    () =>
      openCases.map((c) =>
        buildWorklistItem({
          collectionCase: c,
          aliasById,
          cadenceByTrack,
          invoices: invoicesByResident[c.resident_id] || [],
          ptps: ptpsByCase[c.id] || [],
          today,
        })
      ),
    [openCases, aliasById, cadenceByTrack, invoicesByResident, ptpsByCase, today]
  );

  const sections = useMemo(() => partitionWorklist(items), [items]);
  const progress = useMemo(() => worklistProgress(sections), [sections]);

  const mastercareCadence = cadenceByTrack[TRACK_MASTERCARE] || null;
  const isMastercareDay = isWeeklyReportDay(mastercareCadence, today);

  const isLoading =
    casesQuery.isLoading ||
    aliasQuery.isLoading ||
    cadenceQuery.isLoading ||
    (residentIds.length > 0 && (residentQuery.isLoading || invoiceQuery.isLoading));

  const error =
    casesQuery.error || aliasQuery.error || invoiceQuery.error || residentQuery.error || null;

  return {
    today,
    isLoading,
    error,
    // Raw collections, still needed by the legacy full-case grid.
    openCases,
    allPTPs: ptpQuery.data || [],
    ptpsByCase,
    // Lookups
    residentMap,
    facilityMap,
    llcByCode,
    aliasById,
    invoicesByResident,
    // Cadence
    cadenceRows: cadenceQuery.data || [],
    cadenceByTrack,
    cadenceConfigured: Object.keys(cadenceByTrack).length > 0,
    mastercareCadence,
    isMastercareDay,
    // Worklist
    items,
    sections,
    progress,
  };
}
