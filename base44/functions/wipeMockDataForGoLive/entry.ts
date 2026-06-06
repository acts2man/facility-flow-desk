import { createClientFromRequest } from 'npm:@base44/sdk@0.8.27';
import { createClient as createSupabaseClient } from 'npm:@supabase/supabase-js@2.100.1';

// ─────────────────────────────────────────────────────────────────────────────
// wipeMockDataForGoLive — one-shot pre-launch data wipe
//
// Purpose: clear ALL mock/test data prior to going live with real residents.
// Preserves architecture: facilities, rooms, beds, LLCs, bank accounts, payer
// aliases, chart of accounts, vendor rules, staff, staff documents, training,
// user accounts, roles, permissions, system settings, integrations.
//
// Authorization: PLATFORM ADMIN ONLY (User.role === "admin").
// Idempotent: re-running on an already-clean system returns zeros.
//
// ── Modes ────────────────────────────────────────────────────────────────────
//   POST { mode: "dry_run" }
//     - Snapshots BEFORE counts for every targeted entity.
//     - Returns the planned deletion list, scoping rules, bucket inventory.
//     - Deletes nothing. Writes nothing.
//
//   POST { mode: "execute", confirm: "WIPE_FOR_GOLIVE",
//          start_step?: 1-17,         // resume from a step on retry runs
//          skip_backup?: true,        // skip JSON backups (use after pass 1)
//          delete_delay_ms?: 75,      // throttle between Base44 writes
//          max_retries?: 3,           // 429 retry attempts per row
//          progress_every?: 25 }      // log progress every N deletes
//     - Writes per-entity JSON backups to bucket pre-golive-backup-{ts}/
//       (unless skip_backup is true).
//     - Deletes entities in FK-safe order with throttling and 429 retry.
//     - Resets every Bed.status to vacant; clears planned_move_out_date and
//       backfill_potential_resident_id.
//     - Wipes designated Supabase storage buckets.
//     - Snapshots AFTER counts.
//     - Invokes consistencyAudit (the 18-check Data Audit) and embeds the
//       result in the response.
//
// ── Scoping rules ────────────────────────────────────────────────────────────
//   * Resident, ResidentNew, Lead, PotentialResident: every row is mock per
//     user direction — delete all rows.
//   * Resident-scoped entities (CareNote, Medication, Assessment, etc.):
//     delete all rows.
//   * AssessmentSchedule: delete only rows with a non-empty resident_id.
//   * CommunicationThread: delete rows where resident_id OR lead_id is set.
//     CommunicationMessage / CommunicationAttachment: delete those whose
//     thread_id belongs to a deleted thread.
//   * ComplianceAlert: delete rows with non-empty resident_id.
//   * ComplianceTask: delete rows with non-empty client_name (resident-scoped
//     by name; care_home/facility-only tasks survive).
//   * Mock staff scheduling: Shift, TimeLog, TimeClockEntry,
//     AttendanceException, TimeOffRequest — delete all.
//   * Bed reset: every Bed.status → vacant; clear planned_move_out_date and
//     backfill_potential_resident_id on every bed.
//
// ── Buckets wiped ────────────────────────────────────────────────────────────
//   resident-photos, resident-documents, resident-consent, billing-documents,
//   discharge-paperwork, call-recordings.
//   PRESERVED: facility-images, facility-documents, ivr-audio,
//   care-home-activity, care-home-files.
// ─────────────────────────────────────────────────────────────────────────────

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');

// Entity deletion plan, in FK-safe order. Each step has a label, list of
// entities to drop in that step, and an optional filter that selects which
// rows to delete (defaults to "all rows").
type RowFilter = (row: any, ctx: WipeContext) => boolean;

type Step = {
  label: string;
  entities: { name: string; filter?: RowFilter }[];
};

type WipeContext = {
  deletedThreadIds: Set<string>;
};

const STEPS: Step[] = [
  // 1. Payments first (FK to invoices)
  {
    label: '1. Payments',
    entities: [
      { name: 'AccountingPayment' },
      { name: 'PromiseToPay' },
    ],
  },
  // 2. Invoice line items, then invoices
  {
    label: '2. Invoice line items, invoices, billing runs/exceptions',
    entities: [
      { name: 'InvoiceLineItem' },
      { name: 'AccountingInvoice' },
      { name: 'BillingRun' },
      { name: 'BillingException' },
      { name: 'BillingAuditLog' },
    ],
  },
  // 3. Billing profiles & contacts
  {
    label: '3. Billing profiles and contacts',
    entities: [
      { name: 'BillingProfile' },
      { name: 'BillingContact' },
    ],
  },
  // 4. Collections
  {
    label: '4. Collection records',
    entities: [
      { name: 'CollectionEffort' },
      { name: 'CollectionCase' },
    ],
  },
  // 5. Journal / ledger
  {
    label: '5. Journal and ledger entries',
    entities: [
      { name: 'JournalLine' },
      { name: 'JournalEntry' },
      { name: 'GeneralLedgerTransaction' },
      { name: 'FinancialLedger' },
    ],
  },
  // 6. Bank transactions and dependent rows
  {
    label: '6. Bank transactions, allocations, pairings, reconciliations',
    entities: [
      { name: 'TransactionAllocation' },
      { name: 'BankTransactionPairing' },
      { name: 'BankReconciliation' },
      { name: 'BankTransaction' },
      { name: 'BankFeedTransaction' },
      { name: 'ReceiptPending' },
    ],
  },
  // 7. Care notes / MAR / medications
  {
    label: '7. Care notes, medication logs, medications',
    entities: [
      { name: 'MedicationLog' },
      { name: 'Medication' },
      { name: 'CareNote' },
    ],
  },
  // 8. Assessments
  {
    label: '8. Assessments',
    entities: [
      { name: 'Assessment' },
      { name: 'PreAssessment' },
      { name: 'InPersonAssessment' },
      { name: 'DementiaAssessment' },
      { name: 'HeavyCareAssessment' },
      { name: 'MedicalAssessment' },
      { name: 'MentalHealthAssessment' },
      { name: 'RCFEAssessment' },
      // Resident-scoped schedules only — staff/training/system templates survive.
      { name: 'AssessmentSchedule', filter: (r) => !!r?.resident_id },
    ],
  },
  // 9. LIC602 / insurance / incidents
  {
    label: '9. LIC602, insurance, incidents',
    entities: [
      { name: 'LIC602Alert' },
      { name: 'LIC602Record' },
      { name: 'InsuranceWorkflowActivity' },
      { name: 'InsuranceWorkflow' },
      { name: 'InsuranceAlert' },
      { name: 'InsurancePolicy' },
      { name: 'IncidentReport' },
      { name: 'SSNAccessLog' },
    ],
  },
  // 10. Resident state: holds, alerts, contacts, status history, health flags
  {
    label: '10. Resident holds, alerts, contacts, status history, health flags',
    entities: [
      { name: 'ResidentHoldEvent' },
      { name: 'ResidentAlert' },
      { name: 'ResidentContact' },
      { name: 'ResidentStatusHistory' },
      { name: 'ResidentHealthFlag' },
      { name: 'HealthFlag' },
    ],
  },
  // 11. Assignments / reservations / placement
  {
    label: '11. Assignments, reservations, placement decisions, move history',
    entities: [
      { name: 'Assignment' },
      { name: 'ResidentHomeAssignment' },
      { name: 'BedReservation' },
      { name: 'PlacementDecision' },
      { name: 'MoveHistory' },
      { name: 'MatchingEvaluation' },
    ],
  },
  // 12. Resident documents and call recordings
  {
    label: '12. Resident documents, call recordings, wrap packets',
    entities: [
      { name: 'ResidentDocument' },
      { name: 'CallRecording' },
      { name: 'WrapPacket' },
    ],
  },
  // 13. Residents
  {
    label: '13. Residents',
    entities: [
      { name: 'Resident' },
      { name: 'ResidentNew' },
      { name: 'PotentialResident' },
    ],
  },
  // 14. Leads
  {
    label: '14. Leads',
    entities: [
      { name: 'Lead' },
    ],
  },
  // 15. Communications tied to residents/leads
  {
    label: '15. Communications tied to residents/leads',
    entities: [
      // First mark threads, then drop messages/attachments belonging to those threads.
      {
        name: 'CommunicationThread',
        filter: (r, ctx) => {
          const linked = !!r?.resident_id || !!r?.lead_id;
          if (linked && r?.id) ctx.deletedThreadIds.add(r.id);
          return linked;
        },
      },
      {
        name: 'CommunicationMessage',
        filter: (r, ctx) => !!r?.thread_id && ctx.deletedThreadIds.has(r.thread_id),
      },
      {
        name: 'CommunicationAttachment',
        filter: (r, ctx) => !!r?.thread_id && ctx.deletedThreadIds.has(r.thread_id),
      },
    ],
  },
  // 16. Compliance records tied to residents/leads
  {
    label: '16. Compliance alerts/tasks tied to residents/leads',
    entities: [
      { name: 'ComplianceAlert', filter: (r) => !!r?.resident_id || !!r?.lead_id },
      { name: 'ComplianceTask', filter: (r) => !!r?.client_name },
    ],
  },
  // 17. Mock staff scheduling/timecard data (staff profiles themselves stay)
  {
    label: '17. Mock staff scheduling and timecard data',
    entities: [
      { name: 'TimeClockEntry' },
      { name: 'TimeLog' },
      { name: 'Shift' },
      { name: 'AttendanceException' },
      { name: 'TimeOffRequest' },
    ],
  },
];

const BUCKETS_TO_WIPE = [
  'resident-photos',
  'resident-documents',
  'resident-consent',
  'billing-documents',
  'discharge-paperwork',
  'call-recordings',
];

const PRESERVED_ENTITIES = [
  'Facility', 'Room', 'Bed', 'LLC', 'BankAccount', 'PayerAlias',
  'ChartOfAccounts', 'ExpenseCategory', 'VendorRule', 'Staff',
  'UserFacilityAccess', 'FunctionalAssignment', 'WhitelistedDevice', 'User',
];

const BATCH_SIZE = 500;

// Defaults tuned to stay under Base44's per-second write limit. Empirically a
// concurrency-of-20 burst trips 429 within seconds; sequential at ~75ms (~13/s)
// has been stable. Override per-call via the request body if needed.
const DEFAULT_DELETE_DELAY_MS = 75;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_PROGRESS_EVERY = 25;

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

// Detect rate-limit errors. Base44's SDK surfaces them with HTTP 429 in the
// message or a status code property. Be permissive — match on both common forms.
function isRateLimitError(err: any): boolean {
  if (!err) return false;
  if (err.status === 429 || err.statusCode === 429 || err.code === 429) return true;
  const msg = (err?.message || String(err) || '').toLowerCase();
  return msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests');
}

// Run an operation with exponential-backoff retry on 429s only. Non-rate-limit
// errors throw on the first failure so they aren't silently swallowed.
async function withRetry<T>(
  op: () => Promise<T>,
  maxRetries: number,
  label: string,
  onRetry?: (attempt: number, waitMs: number, err: any) => void,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await op();
    } catch (err: any) {
      if (!isRateLimitError(err) || attempt >= maxRetries) throw err;
      const waitMs = 1000 * Math.pow(2, attempt); // 1s, 2s, 4s
      onRetry?.(attempt + 1, waitMs, err);
      await sleep(waitMs);
      attempt++;
    }
  }
}

Deno.serve(async (req) => {
  const startedAt = new Date().toISOString();
  const log: string[] = [];
  const logLine = (s: string) => { console.log(`[wipeMockDataForGoLive] ${s}`); log.push(s); };

  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Forbidden — platform admin required' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const mode: 'dry_run' | 'execute' = body?.mode === 'execute' ? 'execute' : 'dry_run';
    const confirm: string | undefined = body?.confirm;
    const startStep: number = Math.max(1, Math.min(STEPS.length, Number(body?.start_step) || 1));
    const skipBackup: boolean = body?.skip_backup === true;
    const deleteDelayMs: number = Number.isFinite(body?.delete_delay_ms)
      ? Math.max(0, Number(body.delete_delay_ms))
      : DEFAULT_DELETE_DELAY_MS;
    const maxRetries: number = Number.isFinite(body?.max_retries)
      ? Math.max(0, Number(body.max_retries))
      : DEFAULT_MAX_RETRIES;
    const progressEvery: number = Number.isFinite(body?.progress_every)
      ? Math.max(1, Number(body.progress_every))
      : DEFAULT_PROGRESS_EVERY;

    if (mode === 'execute' && confirm !== 'WIPE_FOR_GOLIVE') {
      return Response.json({
        error: 'Refusing to execute without confirm: "WIPE_FOR_GOLIVE"',
        hint: 'Run dry_run first, review the report, then call again with mode:"execute" and confirm:"WIPE_FOR_GOLIVE".',
      }, { status: 400 });
    }

    logLine(`mode=${mode} invoked_by=${user.email} start_step=${startStep} skip_backup=${skipBackup} delay=${deleteDelayMs}ms retries=${maxRetries} progress_every=${progressEvery}`);

    // ── 1. Build the working set: paginate every targeted entity once. ───────
    // We hold the full list per entity in memory because we need it for both
    // BEFORE counts AND filtered deletion. Page size 500 mirrors existing
    // utilities (deleteAllTestTransactions).
    const ctx: WipeContext = { deletedThreadIds: new Set() };
    const inventory: Record<string, any[]> = {};
    const inventoryErrors: Record<string, string> = {};

    async function fetchAll(entityName: string): Promise<any[]> {
      try {
        const all: any[] = [];
        let page = 0;
        while (true) {
          const batch = await base44.asServiceRole.entities[entityName].list(
            undefined, BATCH_SIZE, page * BATCH_SIZE,
          );
          if (!batch || batch.length === 0) break;
          all.push(...batch);
          if (batch.length < BATCH_SIZE) break;
          page++;
          if (page > 200) { // 100,000-row safety stop
            logLine(`WARN ${entityName} pagination cap hit at ${all.length} rows`);
            break;
          }
        }
        return all;
      } catch (e: any) {
        const msg = e?.message || String(e);
        // Entity may not exist in this deployment; surface but don't fail.
        inventoryErrors[entityName] = msg;
        logLine(`SKIP ${entityName} (list failed: ${msg})`);
        return [];
      }
    }

    // Fetch all targeted entities + every preserved entity (so we can confirm
    // they are unchanged). Done sequentially within each step but the steps
    // run in parallel for inventory only.
    const allTargetedEntityNames = STEPS.flatMap(s => s.entities.map(e => e.name));
    const uniqueTargets = Array.from(new Set(allTargetedEntityNames));

    logLine(`Inventorying ${uniqueTargets.length} target entities and ${PRESERVED_ENTITIES.length} preserved entities…`);

    await Promise.all([
      ...uniqueTargets.map(async (n) => { inventory[n] = await fetchAll(n); }),
      ...PRESERVED_ENTITIES.map(async (n) => { inventory[n] = await fetchAll(n); }),
    ]);

    // BEFORE counts
    const beforeTargets: Record<string, number> = {};
    const beforePreserved: Record<string, number> = {};
    for (const n of uniqueTargets) beforeTargets[n] = (inventory[n] || []).length;
    for (const n of PRESERVED_ENTITIES) beforePreserved[n] = (inventory[n] || []).length;

    // Bed reset preview
    const beds = inventory['Bed'] || [];
    const bedsNeedingReset = beds.filter((b: any) =>
      b?.status !== 'vacant' || b?.planned_move_out_date || b?.backfill_potential_resident_id,
    ).length;

    // Compute the planned deletion targets (apply filters now so dry-run is honest).
    // For step 15 (communications), the thread filter mutates ctx — we run it
    // here in inventory order so message/attachment counts use the same set.
    const plannedDeletions: { step: string; entity: string; rows: number; total: number; rule: string }[] = [];
    for (const step of STEPS) {
      for (const ent of step.entities) {
        const all = inventory[ent.name] || [];
        const matching = ent.filter ? all.filter((r) => ent.filter!(r, ctx)) : all;
        plannedDeletions.push({
          step: step.label,
          entity: ent.name,
          rows: matching.length,
          total: all.length,
          rule: ent.filter ? 'filtered' : 'all_rows',
        });
      }
    }

    // ── 2. Inventory the storage buckets. ────────────────────────────────────
    const supabase = SUPABASE_URL && SUPABASE_KEY
      ? createSupabaseClient(SUPABASE_URL, SUPABASE_KEY)
      : null;

    const bucketInventory: Record<string, { fileCount: number; error?: string; samplePaths: string[] }> = {};
    if (supabase) {
      for (const bucket of BUCKETS_TO_WIPE) {
        try {
          const paths = await listBucketRecursive(supabase, bucket);
          bucketInventory[bucket] = {
            fileCount: paths.length,
            samplePaths: paths.slice(0, 5),
          };
        } catch (e: any) {
          bucketInventory[bucket] = { fileCount: 0, error: e?.message || String(e), samplePaths: [] };
        }
      }
    } else {
      logLine('WARN Supabase env not configured — bucket operations skipped.');
    }

    const dryRunReport = {
      success: true,
      mode,
      invoked_by: user.email,
      started_at: startedAt,
      params: { startStep, skipBackup, deleteDelayMs, maxRetries, progressEvery },
      step_index: STEPS.map((s, i) => ({ step: i + 1, label: s.label })),
      planned_deletions: plannedDeletions,
      before_counts_targets: beforeTargets,
      before_counts_preserved: beforePreserved,
      inventory_errors: inventoryErrors,
      bucket_inventory: bucketInventory,
      bed_reset_preview: { total_beds: beds.length, beds_to_reset: bedsNeedingReset },
      preserved_entities: PRESERVED_ENTITIES,
      total_rows_to_delete: plannedDeletions.reduce((s, p) => s + p.rows, 0),
      total_files_to_delete: Object.values(bucketInventory).reduce((s, b) => s + b.fileCount, 0),
      log,
    };

    if (mode === 'dry_run') {
      logLine(`DRY RUN complete. ${dryRunReport.total_rows_to_delete} rows + ${dryRunReport.total_files_to_delete} files would be deleted.`);
      return Response.json(dryRunReport);
    }

    // ── 3. Backups (execute mode only). ──────────────────────────────────────
    // Write one JSON file per targeted entity to bucket pre-golive-backup-{ts}.
    // The JSON includes the entity name and the full row dump. The full bundle
    // is also returned in the response for local download.
    // skip_backup: true short-circuits this phase — useful on retry passes
    // where the backup was already taken in pass 1.
    const ts = startedAt.replace(/[:.]/g, '-');
    const backupBucket = `pre-golive-backup-${ts}`.toLowerCase();
    const backupBundle: Record<string, any[]> = {};
    const backupResults: Record<string, { uploaded: boolean; path?: string; error?: string }> = {};

    if (skipBackup) {
      logLine('Skipping backup phase (skip_backup=true).');
    } else if (supabase) {
      // Idempotent: ignore "already exists".
      const { error: bucketErr } = await supabase.storage.createBucket(backupBucket, { public: false });
      if (bucketErr && !/already exists|exists/i.test(bucketErr.message || '')) {
        logLine(`WARN failed to create backup bucket: ${bucketErr.message}`);
      } else {
        logLine(`Backup bucket ready: ${backupBucket}`);
      }

      for (const n of uniqueTargets) {
        const rows = inventory[n] || [];
        backupBundle[n] = rows;
        const path = `${n}.json`;
        const payload = JSON.stringify({
          entity: n,
          exported_at: startedAt,
          row_count: rows.length,
          rows,
        }, null, 2);
        try {
          const { error } = await supabase.storage.from(backupBucket).upload(
            path, new TextEncoder().encode(payload), {
              contentType: 'application/json',
              upsert: true,
            },
          );
          if (error) throw error;
          backupResults[n] = { uploaded: true, path: `${backupBucket}/${path}` };
        } catch (e: any) {
          backupResults[n] = { uploaded: false, error: e?.message || String(e) };
          logLine(`WARN backup upload failed for ${n}: ${backupResults[n].error}`);
        }
      }

      // Write a manifest with schema metadata so the export is restorable.
      const manifest = {
        exported_at: startedAt,
        invoked_by: user.email,
        bucket: backupBucket,
        entities: uniqueTargets.map((n) => ({
          name: n,
          row_count: (inventory[n] || []).length,
          file: `${n}.json`,
        })),
        notes: 'Restore by reading each {entity}.json and POSTing rows back via base44.entities[entity].create. ID fields will be regenerated unless explicitly preserved.',
      };
      try {
        await supabase.storage.from(backupBucket).upload(
          '_manifest.json',
          new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
          { contentType: 'application/json', upsert: true },
        );
      } catch (e: any) {
        logLine(`WARN manifest upload failed: ${e?.message || e}`);
      }
    } else {
      // No Supabase — still return the bundle in-response so the user can save it locally.
      for (const n of uniqueTargets) backupBundle[n] = inventory[n] || [];
      logLine('Backup bundle returned in response only (no Supabase storage).');
    }

    // ── 4. Delete entities in FK-safe order. ─────────────────────────────────
    // Re-build ctx so the filter that mutates ctx (CommunicationThread) runs
    // exactly once during deletion in the same order it ran during planning.
    const execCtx: WipeContext = { deletedThreadIds: new Set() };
    const deletedCounts: Record<string, number> = {};
    const deleteErrors: Record<string, string[]> = {};

    // Sequential per-row delete with throttle + 429 retry. Per-row instead of
    // chunked Promise.all because Base44's rate limit is per-second and bursts
    // of 20 concurrent deletes were tripping 429s before the loop finished.
    async function deleteRows(entityName: string, rows: any[]) {
      if (rows.length === 0) {
        deletedCounts[entityName] = (deletedCounts[entityName] || 0);
        return;
      }
      let deleted = 0;
      let retried429 = 0;
      const errs: string[] = [];
      const entityStart = Date.now();
      logLine(`▶ ${entityName}: deleting ${rows.length} rows…`);

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        try {
          await withRetry(
            () => base44.asServiceRole.entities[entityName].delete(row.id),
            maxRetries,
            `${entityName}.delete(${row.id})`,
            (attempt, waitMs) => {
              retried429++;
              logLine(`  ⏳ ${entityName} ${row.id} 429 — retry ${attempt}/${maxRetries} after ${waitMs}ms`);
            },
          );
          deleted++;
        } catch (e: any) {
          errs.push(`${row?.id}: ${e?.message || e}`);
        }
        if (deleteDelayMs > 0) await sleep(deleteDelayMs);
        if ((i + 1) % progressEvery === 0 || (i + 1) === rows.length) {
          logLine(`  · ${entityName}: ${deleted}/${rows.length} deleted${retried429 ? `, ${retried429} 429-retries` : ''}${errs.length ? `, ${errs.length} errors` : ''}`);
        }
      }

      const elapsed = ((Date.now() - entityStart) / 1000).toFixed(1);
      deletedCounts[entityName] = (deletedCounts[entityName] || 0) + deleted;
      if (errs.length) deleteErrors[entityName] = errs.slice(0, 25);
      logLine(`✓ ${entityName}: ${deleted}/${rows.length} deleted in ${elapsed}s (${retried429} 429-retries, ${errs.length} errors)`);
    }

    for (let s = 0; s < STEPS.length; s++) {
      const step = STEPS[s];
      const stepNum = s + 1;
      if (stepNum < startStep) {
        // start_step lets the caller resume after a failed pass without
        // re-scanning entities that are already empty. We still need to run
        // the CommunicationThread filter so deletedThreadIds carries over —
        // but only for that specific case.
        for (const ent of step.entities) {
          const all = inventory[ent.name] || [];
          if (ent.filter && all.length > 0) all.filter((r) => ent.filter!(r, execCtx));
        }
        logLine(`── STEP ${stepNum}: ${step.label} — SKIPPED (start_step=${startStep}) ──`);
        continue;
      }
      logLine(`── STEP ${stepNum}: ${step.label} ──`);
      for (const ent of step.entities) {
        const all = inventory[ent.name] || [];
        if (all.length === 0) {
          deletedCounts[ent.name] = 0;
          continue;
        }
        const matching = ent.filter ? all.filter((r) => ent.filter!(r, execCtx)) : all;
        await deleteRows(ent.name, matching);
      }
    }

    // ── 5. Reset bed status. ─────────────────────────────────────────────────
    let bedsReset = 0;
    const bedResetErrors: string[] = [];
    {
      const all = inventory['Bed'] || [];
      const targets = all.filter((b: any) =>
        b?.status !== 'vacant' || b?.planned_move_out_date || b?.backfill_potential_resident_id,
      );
      logLine(`Resetting ${targets.length}/${all.length} Bed(s) → vacant…`);
      let retried429 = 0;
      for (let i = 0; i < targets.length; i++) {
        const b = targets[i];
        try {
          await withRetry(
            () => base44.asServiceRole.entities.Bed.update(b.id, {
              status: 'vacant',
              planned_move_out_date: null,
              backfill_potential_resident_id: null,
            }),
            maxRetries,
            `Bed.update(${b.id})`,
            (attempt, waitMs) => {
              retried429++;
              logLine(`  ⏳ Bed ${b.id} 429 — retry ${attempt}/${maxRetries} after ${waitMs}ms`);
            },
          );
          bedsReset++;
        } catch (e: any) {
          bedResetErrors.push(`${b?.id}: ${e?.message || e}`);
        }
        if (deleteDelayMs > 0) await sleep(deleteDelayMs);
        if ((i + 1) % progressEvery === 0 || (i + 1) === targets.length) {
          logLine(`  · Bed reset: ${bedsReset}/${targets.length}${retried429 ? `, ${retried429} 429-retries` : ''}${bedResetErrors.length ? `, ${bedResetErrors.length} errors` : ''}`);
        }
      }
      logLine(`Bed reset: ${bedsReset}/${targets.length} updated, ${bedResetErrors.length} errors`);
    }

    // ── 6. Wipe Supabase storage buckets. ────────────────────────────────────
    const bucketResults: Record<string, { listed: number; deleted: number; errors: string[] }> = {};
    if (supabase) {
      for (const bucket of BUCKETS_TO_WIPE) {
        const r = { listed: 0, deleted: 0, errors: [] as string[] };
        try {
          const paths = await listBucketRecursive(supabase, bucket);
          r.listed = paths.length;
          // Remove in chunks of 100 (Supabase remove() handles arrays).
          for (let i = 0; i < paths.length; i += 100) {
            const chunk = paths.slice(i, i + 100);
            const { error } = await supabase.storage.from(bucket).remove(chunk);
            if (error) r.errors.push(error.message);
            else r.deleted += chunk.length;
          }
          logLine(`bucket ${bucket}: deleted ${r.deleted}/${r.listed}${r.errors.length ? ` (${r.errors.length} errors)` : ''}`);
        } catch (e: any) {
          r.errors.push(e?.message || String(e));
          logLine(`bucket ${bucket} ERROR: ${e?.message || e}`);
        }
        bucketResults[bucket] = r;
      }
    }

    // ── 7. AFTER counts. ─────────────────────────────────────────────────────
    const afterTargets: Record<string, number> = {};
    const afterPreserved: Record<string, number> = {};
    await Promise.all([
      ...uniqueTargets.map(async (n) => { afterTargets[n] = (await fetchAll(n)).length; }),
      ...PRESERVED_ENTITIES.map(async (n) => { afterPreserved[n] = (await fetchAll(n)).length; }),
    ]);

    const preservedDelta: Record<string, number> = {};
    for (const n of PRESERVED_ENTITIES) {
      const delta = (afterPreserved[n] ?? 0) - (beforePreserved[n] ?? 0);
      if (delta !== 0) preservedDelta[n] = delta;
    }

    // ── 8. Run the 18-check Data Audit. ──────────────────────────────────────
    let auditResult: any = null;
    try {
      const audit = await base44.functions.invoke('consistencyAudit', {});
      auditResult = audit?.data ?? audit;
      logLine(`consistencyAudit invoked: ${(auditResult?.issues?.length ?? 'n/a')} issues`);
    } catch (e: any) {
      auditResult = { error: e?.message || String(e) };
      logLine(`consistencyAudit invoke failed: ${auditResult.error}`);
    }

    const finishedAt = new Date().toISOString();

    return Response.json({
      success: true,
      mode,
      invoked_by: user.email,
      started_at: startedAt,
      finished_at: finishedAt,
      params: { startStep, skipBackup, deleteDelayMs, maxRetries, progressEvery },
      before_counts_targets: beforeTargets,
      after_counts_targets: afterTargets,
      before_counts_preserved: beforePreserved,
      after_counts_preserved: afterPreserved,
      preserved_entities_delta: preservedDelta,
      deleted_counts: deletedCounts,
      delete_errors: deleteErrors,
      beds_reset: bedsReset,
      bed_reset_errors: bedResetErrors,
      backup_bucket: supabase ? backupBucket : null,
      backup_results: backupResults,
      backup_bundle: backupBundle, // full local-downloadable JSON
      bucket_wipe_results: bucketResults,
      consistency_audit: auditResult,
      inventory_errors: inventoryErrors,
      log,
    });

  } catch (error: any) {
    console.error('[wipeMockDataForGoLive] FATAL', error?.message || error);
    return Response.json({
      error: error?.message || String(error),
      stack: error?.stack,
      log,
    }, { status: 500 });
  }
});

// Recursively list every object path inside a bucket. Supabase's list() does
// not recurse, so we walk folders manually.
async function listBucketRecursive(supabase: any, bucket: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(prefix: string) {
    let offset = 0;
    while (true) {
      const { data, error } = await supabase.storage.from(bucket).list(prefix, {
        limit: 1000,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) throw error;
      if (!data || data.length === 0) break;
      for (const item of data) {
        // Folders surface as entries with id === null.
        if (item.id === null || item.metadata == null) {
          await walk(prefix ? `${prefix}/${item.name}` : item.name);
        } else {
          out.push(prefix ? `${prefix}/${item.name}` : item.name);
        }
      }
      if (data.length < 1000) break;
      offset += data.length;
    }
  }
  await walk('');
  return out;
}
