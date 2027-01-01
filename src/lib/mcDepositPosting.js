// MasterCare deposits from the bank feed -> resident invoices (migration 20261225211700).
// The database decides every plan (mc_deposit_plan); this file only groups and words what it returns.

export const MC_ACTIONS = ["post_new", "link_existing", "hold", "transfer"];

export const MC_ACTION_LABELS = {
  post_new: "Post payment",
  link_existing: "Tie to posted payment",
  hold: "Needs a person",
  transfer: "Transfer started",
};

// Plans the database marks "done" are already matched and are not shown.
export function groupMcPlans(plans) {
  const groups = { post_new: [], link_existing: [], hold: [], transfer: [] };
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

// A held deposit that could pay one of several open invoices (no month in the memo). Only this kind of hold lists
// candidate_invoices; a wrong-account hold never does, so it never gets a pick button. Migration 20261227160500.
export function mcPlanPickable(plan) {
  return !!plan && plan.action === "hold" && Array.isArray(plan.candidate_invoices) && plan.candidate_invoices.length > 1;
}

// Post a held deposit to the invoice a person picked: dry run first, then the real call. Returns { ok, error?, result? }.
export async function applyMcPick(supabase, plan, invoiceId) {
  if (!mcPlanPickable(plan)) return { ok: false, error: plan?.reason || "Nothing to pick." };
  if (!plan.candidate_invoices.some((c) => c.invoice_id === invoiceId)) return { ok: false, error: "That invoice is not one this deposit could be." };
  const args = { p_bank_transaction_id: plan.bank_transaction_id, p_invoice_id: invoiceId };
  const dry = await supabase.rpc("mc_deposit_apply_pick", { ...args, p_dry_run: true });
  if (dry.error) return { ok: false, error: dry.error.message };
  if (!dry.data?.ok) return { ok: false, error: dry.data?.error || "Dry run refused." };
  const real = await supabase.rpc("mc_deposit_apply_pick", { ...args, p_dry_run: false });
  if (real.error) return { ok: false, error: real.error.message };
  if (!real.data?.ok) return { ok: false, error: real.data?.error || "Refused." };
  return { ok: true, result: real.data };
}

// A held deposit that landed in the wrong company: the queue lists the invoices in other companies it could pay
// (transfer_invoices). Only that one kind of hold carries the list. Migration 20270103203100.
export function mcPlanTransferable(plan) {
  return !!plan && plan.action === "hold" && Array.isArray(plan.transfer_invoices) && plan.transfer_invoices.length > 0;
}

// Start the intercompany transfer for a wrong-company deposit to the invoice a person picked: dry run first, then the
// real call. Creates a pending transfer and the sender's task; posts no payment. Returns { ok, error?, result? }.
export async function startMcTransfer(supabase, plan, invoiceId) {
  if (!mcPlanTransferable(plan)) return { ok: false, error: plan?.reason || "Nothing to transfer." };
  if (!plan.transfer_invoices.some((c) => c.invoice_id === invoiceId)) return { ok: false, error: "That invoice is not one this deposit could pay." };
  const args = { p_bank_transaction_id: plan.bank_transaction_id, p_invoice_id: invoiceId };
  const dry = await supabase.rpc("mc_deposit_start_transfer", { ...args, p_dry_run: true });
  if (dry.error) return { ok: false, error: dry.error.message };
  if (!dry.data?.ok) return { ok: false, error: dry.data?.error || "Dry run refused." };
  const real = await supabase.rpc("mc_deposit_start_transfer", { ...args, p_dry_run: false });
  if (real.error) return { ok: false, error: real.error.message };
  if (!real.data?.ok) return { ok: false, error: real.data?.error || "Refused." };
  return { ok: true, result: real.data };
}
