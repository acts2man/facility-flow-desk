// MasterCare deposits from the bank feed -> resident invoices (migration 20261225211700).
// The database decides every plan (mc_deposit_plan); this file only groups and words what it returns.

export const MC_ACTIONS = ["post_new", "link_existing", "hold"];

export const MC_ACTION_LABELS = {
  post_new: "Post payment",
  link_existing: "Tie to posted payment",
  hold: "Needs a person",
};

// Plans the database marks "done" are already matched and are not shown.
export function groupMcPlans(plans) {
  const groups = { post_new: [], link_existing: [], hold: [] };
  for (const p of Array.isArray(plans) ? plans : []) {
    if (!p || p.action === "done") continue;
    (groups[p.action] || groups.hold).push(p);
  }
  return groups;
}

export function sumMcPlans(plans) {
  return Math.round((plans || []).reduce((s, p) => s + Number(p?.amount || 0), 0) * 100) / 100;
}

export function mcPlanCanApply(plan) {
  return !!plan && (plan.action === "post_new" || plan.action === "link_existing") && !!plan.plan_key;
}

export function mcMemoName(plan) {
  const m = plan?.memo || {};
  return [m.initial, m.surname].filter(Boolean).join(" ") || "(no name in memo)";
}

// One deposit: dry run first, then the real call. Returns { ok, error?, result? }.
export async function applyMcPlan(supabase, plan) {
  if (!mcPlanCanApply(plan)) return { ok: false, error: plan?.reason || "Nothing to do." };
  const args = { p_bank_transaction_id: plan.bank_transaction_id, p_plan_key: plan.plan_key };
  const dry = await supabase.rpc("mc_deposit_apply", { ...args, p_dry_run: true });
  if (dry.error) return { ok: false, error: dry.error.message };
  if (!dry.data?.ok) return { ok: false, error: dry.data?.error || "Dry run refused." };
  const real = await supabase.rpc("mc_deposit_apply", { ...args, p_dry_run: false });
  if (real.error) return { ok: false, error: real.error.message };
  if (!real.data?.ok) return { ok: false, error: real.data?.error || "Refused." };
  return { ok: true, result: real.data };
}
