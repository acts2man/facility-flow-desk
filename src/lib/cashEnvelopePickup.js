// Cash-envelope pickup tasks.
//
// When a payment is posted as "Cash — not deposited" with custody "Placed in
// envelope for pickup later (MJ)" — or is EDITED into that state from anything
// else — Mark LaBella and Javier Castro each get a "Pick up cash from envelope"
// task. The task table holds one assignee per row, so it is two rows, written
// together in ONE insert statement (both or neither). Whichever of them marks
// their copy done closes the other: the database trigger
// task_close_cash_envelope_siblings does that (migration
// 20261008143144_cash_envelope_pickup_tasks).
//
// The tasks are keyed to the CHECK — check_group_id when the check has one,
// else the payment id — and a partial unique index on (source_entity_id,
// assigned_to) for this task type refuses a second copy. That index also covers
// CLOSED tasks: if a check's pickup tasks were already done, switching the
// payment away from the envelope and back creates NO new task.
//
// This module never writes a payment row. It runs only AFTER every payment row
// is written (writeThenPickup), and a failure here is reported as a warning —
// the payment always stands.

import { ENVELOPE_CASH_TAKEN_BY } from "@/lib/cashNotDeposited";
import { TASK_ALERT_TYPES, createTaskAlert, writeTaskEvent } from "@/lib/taskAlerts";
import { todayLA, laDateOf } from "@/lib/dateLA";
import { addDaysISO } from "@/lib/collectionsCadence";

export const CASH_ENVELOPE_TASK_TYPE = "cash_envelope_pickup";
export const PICKUP_TASK_TITLE = "Pick up cash from envelope";
// The two people who collect the envelope, matched by name against active
// user profiles (case-insensitive) — the same names the "Cash taken by" list
// shows.
export const PICKUP_ASSIGNEE_NAMES = ["Mark LaBella", "Javier Castro"];

/** True when a payment row (stored or about to be saved) is cash-not-deposited
 *  AND in the envelope. */
export function isEnvelopeState(row) {
  return !!row?.cash_not_deposited && row?.cash_taken_by === ENVELOPE_CASH_TAKEN_BY;
}

/**
 * Should this save raise pickup tasks?
 *
 * @param before  the stored row before the save (null for an original post)
 * @param after   { cash_not_deposited, cash_taken_by } being saved
 */
export function shouldCreatePickupTasks(before, after) {
  if (!isEnvelopeState(after)) return false;
  if (!before) return true;
  // Any stored "envelope" text means the cash is already in an envelope — the
  // ~40 legacy free-text rows ("Placed in MJ envelope", …) and this option
  // itself. Re-saving one of those is not a new envelope.
  if (/envelope/i.test(before.cash_taken_by || "")) return false;
  return !isEnvelopeState(before);
}

/** The task key for a check. */
export function pickupTaskKey({ checkGroupId, paymentId }) {
  return checkGroupId
    ? { source_entity_type: "check_group", source_entity_id: checkGroupId }
    : { source_entity_type: "accounting_payment", source_entity_id: paymentId };
}

export function isUniqueViolation(err) {
  return err?.code === "23505" || /duplicate key value/i.test(err?.message || "");
}

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cents = (n) => Math.round((Number(n) || 0) * 100);
const isLive = (r) => !r?.is_soft_deleted && r?.status !== "reversed";
const distinct = (xs) => [...new Set(xs.filter(Boolean))];

function personName(p) {
  if (!p) return null;
  const n = `${p.first_name || ""} ${p.last_name || ""}`.trim();
  return n || p.display_name || p.email || null;
}

/**
 * Every live payment row of the check: the check_group's rows, plus the target
 * row itself (an amount edit reposts under a new id WITHOUT the group id).
 */
export async function loadCheckRows(base44, { checkGroupId, paymentId }) {
  const rows = [];
  if (checkGroupId) {
    rows.push(...((await base44.entities.AccountingPayment.filter({ check_group_id: checkGroupId })) || []));
  }
  if (paymentId && !rows.some((r) => r.id === paymentId)) {
    rows.push(...((await base44.entities.AccountingPayment.filter({ id: paymentId })) || []));
  }
  return rows.filter(isLive);
}

/**
 * The task's description and acceptance text. Pure.
 *
 * @param opts.rows               live payment rows of the check
 * @param opts.residentNameById   { [resident_id]: "First Last" }
 * @param opts.llcNameById        { [llc_id]: "LLC name" }
 * @param opts.payerNames         distinct payer alias names
 * @param opts.postedByName       who posted the check
 * @param opts.postedOn           'YYYY-MM-DD' (Pacific) it was posted
 * @param opts.editedByName       edit-created only: who changed it to envelope
 * @param opts.editedOn           edit-created only: 'YYYY-MM-DD' (Pacific)
 */
export function buildPickupTaskText({
  rows, residentNameById = {}, llcNameById = {}, payerNames = [],
  postedByName, postedOn, editedByName, editedOn,
}) {
  const totalCents = rows.reduce((s, r) => s + cents(r.amount), 0);
  const envCents = rows.filter(isEnvelopeState).reduce((s, r) => s + cents(r.amount), 0);
  const partial = rows.some((r) => !isEnvelopeState(r));
  const dates = distinct(rows.map((r) => r.payment_date)).sort();
  const refs = distinct(rows.map((r) => r.reference_number));

  const lines = [
    `Cash placed in the envelope for pickup — ${ENVELOPE_CASH_TAKEN_BY}.`,
    `Payer: ${payerNames.length ? payerNames.join(", ") : "—"}`,
    `Check total: ${money(totalCents / 100)} · Payment date: ${dates.join(", ") || "—"}${refs.length ? ` · Ref #${refs.join(", #")}` : ""}`,
  ];
  if (partial) lines.push(`In envelope: ${money(envCents / 100)} of ${money(totalCents / 100)}`);
  lines.push(`Posted by: ${postedByName || "unknown"} on ${postedOn || "—"}`);
  if (editedByName) {
    lines.push(`Changed to envelope by ${editedByName} on ${editedOn || "—"} (originally posted by ${postedByName || "unknown"} on ${postedOn || "—"}).`);
  }
  lines.push("", `Payment rows (${rows.length}):`);
  for (const r of rows) {
    const tag = partial ? (isEnvelopeState(r) ? " (envelope)" : " (not envelope)") : "";
    lines.push(`• ${residentNameById[r.resident_id] || "Unknown resident"} — ${llcNameById[r.llc_id] || r.llc_id || "—"} — ${money(r.amount)}${tag}`);
  }

  return {
    description: lines.join("\n"),
    acceptance_criteria: "Pick up the envelope. Marking either Mark's or Javier's copy done closes both.",
  };
}

/** Mark's and Javier's active user profiles, in PICKUP_ASSIGNEE_NAMES order. */
export async function resolvePickupAssignees(base44) {
  const users = (await base44.entities.User.filter({ is_active: true })) || [];
  const found = PICKUP_ASSIGNEE_NAMES.map((want) =>
    users.find((u) => (personName(u) || "").toLowerCase() === want.toLowerCase()) || null);
  const missing = PICKUP_ASSIGNEE_NAMES.filter((_, i) => !found[i]);
  if (missing.length) throw new Error(`No active user profile found for ${missing.join(" and ")}.`);
  return found;
}

/**
 * Create both pickup tasks for a check, in ONE insert (both or neither).
 *
 * @param opts.checkGroupId  the check's group id (null for a single-row check)
 * @param opts.paymentId     the payment just posted / edited
 * @param opts.actor         the signed-in user ({ id, email, ... })
 * @param opts.edited        true when an edit (not the original post) did it
 * @returns {{ created: object[], alreadyExisted: boolean }}
 */
export async function createEnvelopePickupTasks(base44, { checkGroupId, paymentId, actor, edited = false }) {
  const assignees = await resolvePickupAssignees(base44);
  const rows = await loadCheckRows(base44, { checkGroupId, paymentId });
  if (!rows.length) throw new Error("The payment rows for this check could not be read back.");

  const residentNameById = {};
  for (const id of distinct(rows.map((r) => r.resident_id))) {
    const [res] = (await base44.entities.Resident.filter({ id })) || [];
    residentNameById[id] = personName(res) || "Unknown resident";
  }
  const llcNameById = {};
  for (const llcId of distinct(rows.map((r) => r.llc_id))) {
    const [llc] = (await base44.entities.LLC.filter({ llc_id: llcId })) || [];
    llcNameById[llcId] = llc?.name || llc?.dba_name || llcId;
  }
  const payerNames = [];
  for (const id of distinct(rows.map((r) => r.payer_alias_id))) {
    const [pa] = (await base44.entities.PayerAlias.filter({ id })) || [];
    if (pa?.alias) payerNames.push(pa.alias);
  }

  const posterEmail = rows.map((r) => r.posted_by_email).find(Boolean) || null;
  let postedByName = posterEmail;
  if (posterEmail) {
    const users = (await base44.entities.User.filter({ email: posterEmail })) || [];
    postedByName = personName(users[0]) || posterEmail;
  }
  const createdTimes = rows.map((r) => r.created_at || r.created_date).filter(Boolean).sort();
  const postedOn = createdTimes.length ? laDateOf(createdTimes[0]) : todayLA();
  const actorName = personName(actor) || actor?.email || "unknown";

  const { description, acceptance_criteria } = buildPickupTaskText({
    rows, residentNameById, llcNameById, payerNames, postedByName, postedOn,
    ...(edited ? { editedByName: actorName, editedOn: todayLA() } : {}),
  });

  const key = pickupTaskKey({ checkGroupId, paymentId });
  const payloads = assignees.map((u) => ({
    title: PICKUP_TASK_TITLE,
    description,
    acceptance_criteria,
    task_type: CASH_ENVELOPE_TASK_TYPE,
    ...key,
    assigned_to: u.id,
    assigned_by: actor?.id || null,
    // Reviewer = assignee: "Mark done" closes it outright (the self-close
    // collapse), which is what fires the sibling close.
    reviewer_id: u.id,
    priority: "normal",
    source: "auto",
    status: "pending",
    due_date: addDaysISO(todayLA(), 1),
  }));

  let created;
  try {
    created = (await base44.entities.Task.bulkCreate(payloads)) || [];
  } catch (err) {
    // The check already has its pickup tasks (open or closed) — by design no
    // second set is ever made. Not a failure, so no warning.
    if (isUniqueViolation(err)) return { created: [], alreadyExisted: true };
    throw err;
  }

  for (const task of created) {
    await writeTaskEvent(base44, {
      taskId: task.id, event: "created", toStatus: "pending", actorId: actor?.id,
      detail: edited ? "cash envelope pickup · payment edited to envelope" : "cash envelope pickup · payment posted to envelope",
    });
    try {
      await createTaskAlert(base44, {
        task, alertType: TASK_ALERT_TYPES.ASSIGNED, severity: "info",
        assignedToUserId: task.assigned_to, actorName,
      });
    } catch (e) {
      console.warn("[cashEnvelopePickup] task alert failed (non-blocking)", e);
    }
  }
  return { created, alreadyExisted: false };
}

/**
 * Run every payment write, THEN the pickup step. A write failure throws before
 * the pickup step is reached (no task). A pickup failure never throws — it
 * comes back as `pickupWarning`, and the payment stands.
 */
export async function writeThenPickup(writeAll, pickup) {
  const result = await writeAll();
  let pickupWarning = null;
  try {
    await pickup(result);
  } catch (e) {
    pickupWarning = `The payment was saved, but the envelope pickup task could not be created: ${e?.message || e}`;
  }
  return { ...result, pickupWarning };
}
