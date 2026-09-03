import { useMemo } from "react";
import { useQuery, useQueries, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";
import { buildArrangementRow } from "@/lib/paymentArrangements";

/**
 * usePaymentArrangements — reads and writes for `collection_payment_plan`.
 *
 * THE STATUS IS THE DATABASE'S, ALWAYS.
 * `payment_plan_period_status(plan_id, as_of)` decides whether a period was
 * met, whether it is overdue, what is carried from an earlier period and how
 * many months a pay-down has left. It is the SAME function
 * `build_collections_worklist()` runs to decide whether a case appears on the
 * queue at all, so reading it here is the only way the card and the queue can
 * agree. Nothing in these hooks recomputes any of it.
 *
 * WRITES ARE THE PLAN ROW AND NOTHING ELSE.
 * Recording an arrangement inserts one `collection_payment_plan` row. It does
 * NOT write a `collection_effort` — a database trigger keeps the "Payment Plan"
 * billing flag in step, and a payment arriving under an arrangement is posted
 * silently. Crediting the accountant for money that simply arrived would put
 * work nobody did on the performance scoreboard.
 *
 * It also does not touch the billing profile.
 * `billing_profile.expected_payment_day` is deprecated and stays unused: due
 * dates and terms come from the payer alias by design, so an agreed later date
 * is recorded HERE, where it changes when collections chases and nothing else.
 */

/** Shared prefix so one invalidation refreshes every arrangement view. */
export const ARRANGEMENT_KEY = "collection-payment-plans";

/** The active plan on one case, or null. One per case (unique index). */
export function useCaseArrangement(caseId, asOf = null) {
  const today = asOf || todayLA();

  const planQuery = useQuery({
    queryKey: [ARRANGEMENT_KEY, "case", caseId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("collection_payment_plan")
        .select("*")
        .eq("collection_case_id", caseId)
        .eq("status", "active")
        .limit(1);
      if (error) throw error;
      return (data || [])[0] || null;
    },
    enabled: !!caseId,
    staleTime: 60_000,
  });

  const plan = planQuery.data || null;

  const statusQuery = useQuery({
    queryKey: [ARRANGEMENT_KEY, "status", plan?.id, today],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("payment_plan_period_status", {
        p_plan_id: plan.id,
        p_as_of: today,
      });
      if (error) throw error;
      return data || null;
    },
    enabled: !!plan?.id,
    staleTime: 60_000,
  });

  return {
    plan,
    status: statusQuery.data || null,
    isLoading: planQuery.isLoading || (!!plan?.id && statusQuery.isLoading),
    error: planQuery.error || statusQuery.error || null,
  };
}

/**
 * The active plan for a RESIDENT, found through their open collection cases.
 *
 * The resident's Collections tab has a resident, not a case, and a resident can
 * hold more than one open case. Only one of them can be on an arrangement in
 * practice, so the first active plan found is the resident's — and the case it
 * belongs to comes back with it, because the card needs somewhere to send an
 * edit.
 */
export function useResidentArrangement(residentId, asOf = null) {
  const today = asOf || todayLA();

  const query = useQuery({
    queryKey: [ARRANGEMENT_KEY, "resident", residentId],
    queryFn: async () => {
      const { data: cases, error: caseErr } = await supabase
        .from("collection_case")
        .select("id")
        .eq("resident_id", residentId)
        .neq("status", "closed");
      if (caseErr) throw caseErr;
      const ids = (cases || []).map((c) => c.id);
      if (ids.length === 0) return null;

      const { data, error } = await supabase
        .from("collection_payment_plan")
        .select("*")
        .in("collection_case_id", ids)
        .eq("status", "active")
        .limit(1);
      if (error) throw error;
      return (data || [])[0] || null;
    },
    enabled: !!residentId,
    staleTime: 60_000,
  });

  const plan = query.data || null;

  const statusQuery = useQuery({
    queryKey: [ARRANGEMENT_KEY, "status", plan?.id, today],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("payment_plan_period_status", {
        p_plan_id: plan.id,
        p_as_of: today,
      });
      if (error) throw error;
      return data || null;
    },
    enabled: !!plan?.id,
    staleTime: 60_000,
  });

  return {
    plan,
    status: statusQuery.data || null,
    isLoading: query.isLoading || (!!plan?.id && statusQuery.isLoading),
    error: query.error || statusQuery.error || null,
  };
}

/**
 * Every arrangement, with this period's status against each — the list view.
 *
 * `status` defaults to 'active' because "who is on an arrangement" is the
 * question the list exists to answer; the other statuses are history and are
 * asked for explicitly.
 *
 * Each plan's status is a separate RPC call (`useQueries`), which is honest:
 * there is no bulk form of `payment_plan_period_status`, and inventing one on
 * the client would be exactly the divergence this whole feature avoids. The
 * arrangement count is small by nature — these are hand-negotiated agreements,
 * not a table that grows with the roster.
 */
export function useArrangements({ statuses = ["active"], asOf = null } = {}) {
  const today = asOf || todayLA();
  const statusKey = [...statuses].sort().join(",");

  const plansQuery = useQuery({
    queryKey: [ARRANGEMENT_KEY, "list", statusKey],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("collection_payment_plan")
        .select("*")
        .in("status", statuses)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    staleTime: 60_000,
  });

  const plans = useMemo(() => plansQuery.data || [], [plansQuery.data]);

  const statusResults = useQueries({
    queries: plans.map((p) => ({
      queryKey: [ARRANGEMENT_KEY, "status", p.id, today],
      queryFn: async () => {
        const { data, error } = await supabase.rpc("payment_plan_period_status", {
          p_plan_id: p.id,
          p_as_of: today,
        });
        if (error) throw error;
        return data || null;
      },
      staleTime: 60_000,
    })),
  });

  // `useQueries` returns a NEW array every render, so this is computed plainly
  // rather than memoised — a useMemo keyed on it would never hit anyway.
  const rows = plans.map((plan, i) => ({
    plan,
    status: statusResults[i]?.data || null,
    statusLoading: statusResults[i]?.isLoading === true,
  }));

  // The residents behind the plans, so the list can print a name rather than a
  // uuid. One batched read, and only once there are plans to name.
  const residentIds = useMemo(
    () => Array.from(new Set(plans.map((p) => p.resident_id).filter(Boolean))),
    [plans]
  );
  const residentsQuery = useQuery({
    queryKey: [ARRANGEMENT_KEY, "residents", residentIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("resident")
        .select("id, first_name, last_name, llc_id")
        .in("id", residentIds);
      if (error) throw error;
      return data || [];
    },
    enabled: residentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const residentById = useMemo(
    () => Object.fromEntries((residentsQuery.data || []).map((r) => [r.id, r])),
    [residentsQuery.data]
  );

  return {
    rows,
    residentById,
    isLoading: plansQuery.isLoading,
    error: plansQuery.error || residentsQuery.error || null,
  };
}

/**
 * Record an arrangement, or cancel one.
 *
 * `record` inserts the plan row built by `buildArrangementRow`. The unique
 * index `cpp_one_active_per_case` means a second active plan on the same case
 * is rejected by the database rather than by a client-side check that could go
 * stale between the read and the write; the error is surfaced in the operator's
 * own words rather than as a constraint name.
 */
export function useArrangementMutations() {
  const qc = useQueryClient();

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: [ARRANGEMENT_KEY] });
    // The queue stands a case down off the arrangement, and the billing flag is
    // applied by a trigger — both are read elsewhere, so refresh them too.
    qc.invalidateQueries({ queryKey: ["collections-worklist"] });
    qc.invalidateQueries({ queryKey: ["resident-billing-flags"] });
  };

  const record = useMutation({
    mutationFn: async ({ form, caseId, residentId, createdBy }) => {
      const row = buildArrangementRow(form, { caseId, residentId, createdBy });
      const { data, error } = await supabase
        .from("collection_payment_plan")
        .insert(row)
        .select("*")
        .single();
      if (error) {
        if (String(error.message || "").includes("cpp_one_active_per_case")) {
          throw new Error(
            "This case already has an active arrangement. Cancel the existing one before recording a new one."
          );
        }
        throw error;
      }
      return data;
    },
    onSuccess: invalidate,
  });

  const cancel = useMutation({
    mutationFn: async ({ planId }) => {
      const { error } = await supabase
        .from("collection_payment_plan")
        .update({ status: "cancelled" })
        .eq("id", planId);
      if (error) throw error;
    },
    onSuccess: invalidate,
  });

  return { record, cancel };
}
