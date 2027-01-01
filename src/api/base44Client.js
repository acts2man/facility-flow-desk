import { createClient } from '@base44/sdk';
import { appParams } from '@/lib/app-params';
import { supabase } from '@/lib/supabaseClient';
import { makeSupabaseEntities, mapEntityRead, mapEntityWrite } from '@/api/supabaseEntities';
import { buildInvoicePdfBase64 } from '@/lib/invoicePdfGenerator';
// Shared with the emailed invoice PDF: one source of truth for "what is owed".
import { loadArrearsBlock } from '../../supabase/functions/_shared/invoiceArrears.ts';
import { generateStatementPdf } from '@/lib/statementPdfGenerator';
import { todayLA } from '@/lib/dateLA';

const { appId, token, functionsVersion, appBaseUrl } = appParams;

// Off-platform safety: the real @base44/sdk client is now only used for
// `.integrations` (everything else is overridden below). A missing/blank
// VITE_BASE44_APP_ID must NOT throw at import time and white-screen the app, so
// we wrap creation and fall back to a stub. The stub's integration calls throw
// a clear error only when actually invoked — never at module load.
function makeBase44Stub() {
  const unavailable = () => {
    throw new Error('Base44 integrations not available off-platform');
  };
  return {
    integrations: {
      Core: {
        UploadFile: unavailable,
      },
    },
  };
}

let base44Client;
try {
  //Create a client with authentication required
  base44Client = createClient({
    appId,
    token,
    functionsVersion,
    serverUrl: '',
    requiresAuth: false,
    appBaseUrl
  });
} catch (err) {
  console.warn('[strangler] Base44 SDK client unavailable off-platform; integrations disabled until called.', err);
  base44Client = makeBase44Stub();
}

// ---------------------------------------------------------------------------
// Strangler-migration hybrid client.
//
// `.entities`     -> backed by Supabase (src/api/supabaseEntities.js).
// `.auth`         -> backed by Supabase Auth (object below).
// `.functions`    -> no-op shim (backend functions not yet ported to Supabase).
// `.integrations` -> still delegate to the real @base44/sdk client, unchanged.
//
// All importers keep `import { base44 } from '@/api/base44Client'` and the same
// call shapes; only the data/auth/function *backends* move off Base44. The
// Proxy intercepts the overridden top-level properties and forwards everything
// else (e.g. `.integrations`) to the genuine Base44 client via Reflect.get.
// ---------------------------------------------------------------------------
const supabaseEntities = makeSupabaseEntities(supabase);

// The `User` Base44 entity is backed by the Supabase `user_profile` table.
// Keep this table name in sync with ENTITY_ALIASES in supabaseEntities.js.
const USER_PROFILE_TABLE = 'user_profile';

// Supabase-backed replacement for base44.auth.*. Returns Base44-User-shaped
// objects so AuthContext and every consumer keep working unchanged. Profile
// identity (name, photo, role, active) lives in the `user_profile` row, mapped
// to/from the Base44 shape via the shared mapEntityRead/mapEntityWrite helpers.
const supabaseAuth = {
  async me() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw { status: 401 };

    // Fetch the caller's profile row; self-provision a minimal row the first
    // time an authenticated user without a profile signs in.
    let { data: row, error } = await supabase
      .from(USER_PROFILE_TABLE)
      .select('*')
      .eq('id', user.id)
      .maybeSingle();
    if (error) throw error;

    if (!row) {
      const { data: created, error: insertError } = await supabase
        .from(USER_PROFILE_TABLE)
        .insert({ id: user.id, email: user.email, role: 'staff' })
        .select()
        .single();
      if (insertError) throw insertError;
      row = created;
    }

    const profile = mapEntityRead(USER_PROFILE_TABLE, row);
    return {
      id: user.id,
      email: user.email,
      first_name: profile.first_name || '',
      last_name: profile.last_name || '',
      full_name: profile.full_name,
      role: profile.role || 'staff',
      is_active: profile.is_active ?? true,
      profile_completed: true,
      tab_access: Array.isArray(profile.tab_access) ? profile.tab_access : [],
      profile_picture_url: profile.profile_picture_url ?? null,
      // Communications: the inbox access filter (lib/threadAccess.js
      // getUserDepartments) and the From-address selector read these
      // verbatim off the user object. Sourced from the same user_profile row.
      inbox_email: profile.inbox_email ?? null,
      department: profile.department ?? null,
      departments: profile.departments ?? null,
      // Per-user email signature (HTML), appended to outgoing mail. Pulled by
      // the select('*') above; exposed app-wide via useAuth() like inbox_email.
      email_signature: profile.email_signature ?? "",
      // Per-user UI theme ('light' | 'dark'), persisted on the user_profile row
      // and applied app-wide by ThemeContext. null when unset → defaults to
      // light. Written via auth.updateMe({ theme }); see ThemeContext.jsx.
      theme: profile.theme ?? null,
      // DISPLAY-ONLY per-user role label override (user_profile.display_role_label).
      // When non-blank it is rendered in place of the role label for this user;
      // null/absent falls back to roleDisplayName(). Purely presentational — it
      // is NEVER read by a permission check. Rendered via displayRoleFor() in
      // lib/permissions.js. `undefined` while the column does not exist, which
      // the fallback handles.
      display_role_label: profile.display_role_label ?? null,
      // The test login is the one marked exclude_from_task_assignment. The overseer calendar's "test" switch opens the calendar for that
      // login only (calendarOpenFor); without this field on the user object "test" opened it for nobody. Never a permission by itself.
      exclude_from_task_assignment: profile.exclude_from_task_assignment === true,
    };
  },

  async logout(redirect) {
    await supabase.auth.signOut();
    if (redirect) {
      window.location.assign('/');
    }
  },

  redirectToLogin() {
    window.location.assign('/');
  },

  async updateMe(data) {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw { status: 401 };
    const patch = mapEntityWrite(USER_PROFILE_TABLE, data);
    const { data: updated, error } = await supabase
      .from(USER_PROFILE_TABLE)
      .update(patch)
      .eq('id', user.id)
      .select()
      .single();
    if (error) throw error;
    return mapEntityRead(USER_PROFILE_TABLE, updated);
  },
};

// Today's date as YYYY-MM-DD, used as a default run/invoice date when a routed
// call omits one. MUST be the America/Los_Angeles calendar date (never UTC):
// this value defaults p_run_date / p_date for run_recurring_billing,
// claim_invoice_number, and generate_loa_invoice, so a UTC-derived date would
// bill/number against "tomorrow" between ~4pm PT and midnight. See CLAUDE.md
// timezone rule and src/lib/dateLA.js.
function today() {
  return todayLA();
}

// Extract a structured error message from a supabase.functions.invoke() failure.
// A non-2xx edge response (e.g. send-invoices' 422 "no prior send" guard) comes
// back as a FunctionsHttpError carrying the raw Response on `.context`; the JSON
// body ({ error }) is only reachable by reading it. Some SDK builds instead put
// an already-parsed object on `.context` — handle both, then fall back to the
// error message and finally the caller's default.
async function readFunctionError(error, fallback) {
  const ctx = error?.context;
  try {
    if (ctx && typeof ctx.json === 'function') {
      const body = await ctx.json();
      if (body && body.error) return body.error;
    } else if (ctx && typeof ctx === 'object' && ctx.error) {
      return ctx.error;
    }
  } catch (_) {
    /* body was not JSON — fall through to the message/fallback */
  }
  return error?.message || fallback;
}

// Read the FULL structured JSON body of a non-2xx edge response (the Response
// on error.context can be read only ONCE, so callers that need the body use
// this instead of readFunctionError). Returns the parsed object or null.
async function readFunctionErrorBody(error) {
  const ctx = error?.context;
  try {
    if (ctx && typeof ctx.json === 'function') return await ctx.json();
    if (ctx && typeof ctx === 'object') return ctx;
  } catch (_) { /* not JSON */ }
  return null;
}

// Plain-language "already emailed" message for the send-invoices 409 guard.
function alreadyEmailedMessage(sentAt) {
  let when = '';
  if (sentAt) {
    try {
      when = ` on ${new Date(sentAt).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' })}`;
    } catch { when = ''; }
  }
  return `Already emailed${when} — not sent again.`;
}

// ---------------------------------------------------------------------------
// Backend-function routing. Each Base44 function name maps to a Supabase RPC
// plus an `args(payload)` mapper that translates the EXISTING call-site payload
// onto the RPC's parameters (mappers were built by inspecting the real
// invocations in this repo).
//
// SAFE DEFAULT: every RPC that declares a `p_dry_run` parameter defaults to
// TRUE when the caller omits `dry_run`, so a routed call never performs a live
// mutation unless the call site explicitly opts in. (Exceptions:
// importBankTransaction and validateAndCodeTransaction deliberately default to
// FALSE — see their entries.) RPCs
// without a dry-run parameter (run_recurring_billing, generate_loa_invoice,
// the two inferred signatures) get no injected flag — see PR caveats.
//
// A route may also define an optional `mapResponse(rpcJson)` translator; when
// present, the invoke path applies it to the backend result BEFORE wrapping it
// as { data }. Routes without one are wrapped unchanged.
//
// Functions intentionally NOT routed (matchInvoiceToTransaction,
// simulateRecurringBilling) fall through to the loud-throw below rather than
// silently no-opping.
// ---------------------------------------------------------------------------
const FUNCTION_ROUTES = {
  // triggerCatchUpOnProfileCreate — Supabase Edge Function port of the Base44
  // entity-hook (see supabase/functions/triggerCatchUpOnProfileCreate/index.ts).
  // Invoked by the Activation Wizard right after the billing-setup-complete
  // sentinel update, with the new BillingProfile id. The function loads the
  // profile by id and generates any admission catch-up invoice(s), then stamps
  // go_live_date. Returns the Edge Function's JSON body unchanged via { data }.
  triggerCatchUpOnProfileCreate: {
    edge: 'triggerCatchUpOnProfileCreate',
    args: (p = {}) => ({ profile_id: p.profile_id }),
  },

  // claim_invoice_number(p_facility_id uuid, p_customer_id uuid, p_date date,
  //   p_resident_id uuid, p_billing_profile_id uuid, p_payer_alias_id uuid,
  //   p_period_start date, p_period_end date, p_notes text) returns jsonb
  //   { id, invoice_number, seq, llc_code, llc_id, facility_id, year, status }.
  // SECURITY DEFINER RPC that claims the next per-LLC invoice number
  // ({CODE}-INV-{YYYY}-{NNNN}) and creates a status='draft' accounting_invoice,
  // replacing the deleted Base44 claimInvoiceNumber. The call site
  // (InvoiceFormDialog.claimNumber) reads res.data.id / res.data.invoice_number
  // unchanged. LLC is derived server-side from facility (NEVER resident.llc_id).
  // See src/database/migration-claim-invoice-number.sql.
  // run_payee_auto_match(p_bank_transaction_ids uuid[], p_dry_run boolean,
  //   p_force_register_id uuid, p_force_vendor_id uuid,
  //   p_learn_alias_from_description boolean) returns jsonb. Port of the dead
  // Base44 runPayeeAutoMatch engine — see
  // supabase/migrations/20260911064408_run_payee_auto_match.sql for the full
  // matching rules (check # -> check_register, ACH tail -> vendor.
  // ach_account_last4). SAFE DEFAULT: p_dry_run defaults to true, matching the
  // house rule, so an omitted dry_run only computes/returns the preview and
  // writes nothing. The /payee-matching screen (PayeeMatching.jsx) calls this
  // three ways: { dry_run:true } for "Run Scan"/"Re-run Scan"; { dry_run:false,
  // bank_transaction_ids:[...] } to bulk-apply the confident set; and
  // { dry_run:false, bank_transaction_ids:[one_id], force_register_id |
  // force_vendor_id, learn_alias_from_description? } for a single needs_review
  // row's manual pick. Business outcomes (scan results, or { success, error })
  // arrive INSIDE data and are read verbatim by the page — see res.data.scanned
  // / res.data.by_state / res.data.results / res.data.committed /
  // res.data.partial_failures (scan) or res.data.success / res.data.error
  // (single pick).
  runPayeeAutoMatch: {
    rpc: 'run_payee_auto_match',
    args: (p = {}) => ({
      p_bank_transaction_ids: p.bank_transaction_ids ?? null,
      p_dry_run: p.dry_run ?? true,
      p_force_register_id: p.force_register_id ?? null,
      p_force_vendor_id: p.force_vendor_id ?? null,
      p_learn_alias_from_description: p.learn_alias_from_description ?? false,
    }),
  },

  // get_payee_match_suggestion(p_transaction_id uuid) returns jsonb. Added in
  // supabase/migrations/20260911073933_shared_payee_matching_engine.sql —
  // single-transaction lookup that calls the SAME find_payee_matches core
  // run_payee_auto_match uses (one shared matching engine, no duplicate
  // implementation). Used by Expense Coding's suggestion-on-open
  // (ExpenseCoding.jsx CodingModal) to prefill payee/category/facility/LLC
  // from the shared engine's top-ranked candidate. Returns
  // { state, mechanism, note, extracted_tail, apply_vendor, apply_register,
  //   candidate_vendor_ids/_names/_register_ids/_scores (best-first),
  //   top_vendor_id, suggested_category_id, suggested_facility_id,
  //   suggested_llc_id } or { state: 'already_coded' | 'not_found' } or
  // { error: 'not_authorized' }.
  getPayeeMatchSuggestion: {
    rpc: 'get_payee_match_suggestion',
    args: (p = {}) => ({
      p_transaction_id: p.transaction_id,
    }),
  },

  claimInvoiceNumber: {
    rpc: 'claim_invoice_number',
    args: (p = {}) => ({
      p_facility_id: p.facility_id,
      p_customer_id: p.customer_id,
      p_date: p.date ?? today(),
      p_resident_id: p.resident_id ?? null,
      p_billing_profile_id: p.billing_profile_id ?? null,
      p_payer_alias_id: p.payer_alias_id ?? null,
      p_period_start: p.period_start ?? null,
      p_period_end: p.period_end ?? null,
      p_notes: p.notes ?? null,
    }),
  },

  // run_recurring_billing(p_run_date date DEFAULT NULL,
  //                       p_budget_seconds integer DEFAULT 240) RETURNS jsonb
  //
  // ⚠️ EVERY ROUTED CALL IS LIVE AND WRITES INVOICES. ⚠️
  // The RPC has exactly two parameters. There is NO p_dry_run parameter and NO
  // scope-filter parameter (no resident_ids / facility_ids / billing_profile_ids
  // / ignore_billing_date). Any such key in a caller's payload is silently
  // DROPPED by the args mapper below while the run still commits — so a call
  // site must never present a "dry run", "preview", or "scope" control for these
  // two routes. There is no non-writing code path to honor them with.
  //
  // Returns jsonb with these top-level keys (no nesting):
  //   run_date, candidates, processed, invoices_created, skipped_no_new_invoice,
  //   errors, partial_completion, remaining_unprocessed, elapsed_seconds,
  //   results  -- array of { profile_id, result } or { profile_id, error }
  // There is no `summary` object and no `scope_filters` / `dry_run` key.
  manualRecurringBillingRun: {
    rpc: 'run_recurring_billing',
    args: (p = {}) => ({
      p_run_date: p.run_date ?? today(),
      p_budget_seconds: p.budget_seconds ?? 240,
    }),
  },
  // Same RPC, same contract as manualRecurringBillingRun above: two parameters
  // only, no dry-run and no scope parameters, and every routed call runs LIVE.
  recurringBillingRun: {
    rpc: 'run_recurring_billing',
    args: (p = {}) => ({
      p_run_date: p.run_date ?? today(),
      p_budget_seconds: p.budget_seconds ?? 240,
    }),
  },

  // validate_billing_profile_mapping(p_payer_alias_id uuid, p_payer_name text)
  // returns jsonb { valid: boolean, error?: string }. Call site
  // (BillingProfileSection saveMutation) passes { payer_alias_id, payer_name }
  // and reads res.data.valid / res.data.error before allowing the save. No
  // dry-run param — read-only validation. The invoke wrapper returns
  // { data: <jsonb> } unchanged, so res.data.valid / res.data.error resolve
  // directly, and a Supabase rpc error is thrown rather than swallowed.
  validateBillingProfileMapping: {
    rpc: 'validate_billing_profile_mapping',
    args: (p = {}) => ({
      p_payer_alias_id: p.payer_alias_id,
      p_payer_name: p.payer_name,
    }),
  },

  // generate_loa_invoice(p_profile_id uuid, p_invoice_number int, p_run_date date).
  // Call site: { billing_profile_id, invoice_number }.
  generateKaiserLOAInvoice: {
    rpc: 'generate_loa_invoice',
    args: (p = {}) => ({
      p_profile_id: p.billing_profile_id,
      p_invoice_number: p.invoice_number,
      p_run_date: p.run_date ?? today(),
    }),
  },

  // generate_transfer_final_invoice — signature inferred from the call-site
  // payload { resident_id, old_facility_id, transfer_date }.
  generateTransferFinalInvoice: {
    rpc: 'generate_transfer_final_invoice',
    args: (p = {}) => ({
      p_resident_id: p.resident_id,
      p_old_facility_id: p.old_facility_id,
      p_transfer_date: p.transfer_date,
    }),
  },

  // transfer_resident(p_resident_id uuid, p_new_bed_id uuid, p_transfer_date date)
  // returns jsonb. Atomic server-side transfer: closes the old assignment, opens
  // the new one at p_new_bed_id, frees/occupies beds (with a server-side
  // double-book guard), generates the final invoice at the old facility, syncs
  // resident facility/llc, and writes move_history — all in one transaction.
  // Call site (TransferDialog) reads { success, transfer_type, final_invoice,
  // move_history, error }.
  transfer_resident: {
    rpc: 'transfer_resident',
    args: (p = {}) => ({
      p_resident_id: p.resident_id,
      p_new_bed_id: p.new_bed_id,
      p_transfer_date: p.transfer_date,
    }),
  },

  // discharge_resident(p_resident_id uuid, p_discharge_date date,
  //   p_discharge_type text DEFAULT 'discharged', p_bill_through date DEFAULT NULL,
  //   p_reason text DEFAULT NULL) returns jsonb
  //   { success, status_set, assignments_closed, beds_freed, profiles_deactivated,
  //     holds_closed, alerts_resolved, invoices, skipped, ... }.
  // ONE atomic transaction: resident status + discharge fields + bed/room
  // pointers, resident_stay closure, assignment closure, UNCONDITIONAL bed
  // release, recurring-billing deactivation, hold closure, alert resolution,
  // and the resident_status_history audit row.
  //
  // It DOES mint the final invoices, unconditionally — the billing loop has no
  // skip path. It calls generate_discharge_final_invoice (SINGULAR) once per
  // billing profile, billing through p_bill_through, which coalesces to
  // p_discharge_date. Results come back as `invoices` (array) and `skipped`
  // (array of { payer, reason }). There is no discharge-without-billing.
  //
  // Validation failures RAISE (invalid/missing/future date, unknown discharge
  // type, already-discharged resident), so they arrive as a thrown Postgres
  // error with a readable message rather than { success:false }.
  dischargeResident: {
    rpc: 'discharge_resident',
    args: (p = {}) => ({
      p_resident_id:    p.resident_id,
      p_discharge_date: p.discharge_date,
      p_discharge_type: p.discharge_type,
      p_bill_through:   p.bill_through ?? p.discharge_date,
      p_reason:         p.reason ?? p.notes ?? null,
    }),
  },

  // swap_resident_bed_assignments(p_pairs jsonb, p_dry_run boolean) returns jsonb
  // { results: [...], error }. Same-facility bed swap (NOT a transfer; no billing
  // effect). Call site (SwapBedsModal) sends { pairs:[{resident_a_id,resident_b_id}],
  // dry_run } in a two-step flow: dry_run:true preview (status would_swap) then
  // dry_run:false commit (status swapped). p_dry_run uses `?? true` so an EXPLICIT
  // false (the real commit) passes through unchanged — only a missing/undefined
  // flag falls back to the safe true default.
  swapResidentBedAssignments: {
    rpc: 'swap_resident_bed_assignments',
    args: (p = {}) => ({
      p_pairs: p.pairs,
      p_dry_run: p.dry_run ?? true,
    }),
  },

  // update_llc_details(p_record_id uuid, p_legal_name, p_ein, p_license_number,
  //   p_pending_license_change bool, p_change_notes, p_effective_date date)
  //   returns jsonb { success, audit_entries_created, error }. Updates the LLC
  //   row (name/ein/ccld/pending_license_change) and writes llc_audit_log rows.
  //   Call site (LLCEditDialog) reads res.data.success / .audit_entries_created /
  //   .error. payload.llc_id is identifier-only and is NOT passed — the llc_id
  //   code mutation is handled separately via a direct LLC.update in the dialog.
  //   No dry-run param.
  updateLLCDetails: {
    rpc: 'update_llc_details',
    args: (p = {}) => ({
      p_record_id: p.record_id,
      p_legal_name: p.legal_name,
      p_ein: p.ein,
      p_license_number: p.license_number,
      p_pending_license_change: p.pending_license_change,
      p_change_notes: p.change_notes,
      p_effective_date: p.effective_date,
    }),
  },

  // fire_pcp_alert(p_pcp_choice text, p_resident_id uuid, p_res_name text,
  //   p_pcp_override_reason text, p_cheema_appt_date date, p_cheema_appt_time text,
  //   p_pcp_appointment_date date, p_pcp_appointment_time text,
  //   p_current_pcp_name text) returns jsonb. Call sites (ActivationWizard) pass
  //   a subset of these per pcp_choice (override vs cheema/existing); absent keys
  //   map to undefined and the RPC accepts them as null. No dry-run param — this
  //   only inserts an alert row, so it always executes.
  firePCPAlert: {
    rpc: 'fire_pcp_alert',
    args: (p = {}) => ({
      p_pcp_choice: p.pcp_choice,
      p_resident_id: p.resident_id,
      p_res_name: p.res_name,
      p_pcp_override_reason: p.pcp_override_reason,
      p_cheema_appt_date: p.cheema_appt_date,
      p_cheema_appt_time: p.cheema_appt_time,
      p_pcp_appointment_date: p.pcp_appointment_date,
      p_pcp_appointment_time: p.pcp_appointment_time,
      p_current_pcp_name: p.current_pcp_name,
    }),
  },

  // find_resident_by_name_and_dob(p_first_name text, p_last_name text,
  //   p_date_of_birth date) returns jsonb { residents: [...] }. Call site
  //   (ActivationWizard gated fallback) passes { first_name, last_name,
  //   date_of_birth } and reads res.data.residents ([0].id). No dry-run param —
  //   read-only lookup.
  findResidentByNameAndDOB: {
    rpc: 'find_resident_by_name_and_dob',
    args: (p = {}) => ({
      p_first_name: p.first_name,
      p_last_name: p.last_name,
      p_date_of_birth: p.date_of_birth,
    }),
  },

  // sync_resident_from_assignment(p_resident_id uuid, p_bed_id uuid) returns
  //   jsonb. Call sites (ConvertToResidentDialog, TransferDialog, Assignments)
  //   pass { resident_id, bed_id }; the RPC derives the Assignment -> Bed -> Room
  //   -> Facility -> llc_id chain and syncs resident.assigned_facility_id /
  //   llc_id. No dry-run param — callers rely on a thrown error for failure.
  syncResidentFromAssignment: {
    rpc: 'sync_resident_from_assignment',
    args: (p = {}) => ({
      p_resident_id: p.resident_id,
      p_bed_id: p.bed_id,
    }),
  },

  // Wrap-packet submission email. Routed to a Supabase EDGE function (not an
  // RPC) because it assembles file attachments and sends over the network via
  // Resend — SQL functions can't (same reason as crmSendMessage /
  // sendMCNotificationEmail below). No args mapper: the edge function reads the
  // raw call-site payload ({ resident_id, recipient_override }) directly and
  // returns { success, attachments_count, sent_to, error } — the shape both call
  // sites (billing/WrapPacketSection, activation Step6Summary) already read.
  // (Was previously mis-routed to a submit_wrap_packet RPC, which cannot send
  // mail — that was the staff-facing "Submission failed" error.)
  submitWrapPacket: { edge: "submit-wrap-packet" },

  // MasterCare Long-Term REFERRAL email (lead card). Edge function for the same reason as submitWrapPacket: it
  // attaches a file and sends through Resend. Payload { action: "preview"|"send", lead_id, document_id?, note?,
  // test_mode?, resend? }; the recipient is NEVER in the payload (resolved server-side). Answers HTTP 200 with
  // { success, error?, preview? ... }. Hand-deployed: not in supabase/config.toml.
  mcReferralSend: { edge: "mc-referral-send" },

  // Send a generated admission form to PandaDoc for e-signature. Payload { action: "preview"|"send", source:
  // "resident"|"lead", document_id, recipients?, message?, resend? }. Declared in supabase/config.toml.
  pandadocSend: { edge: "pandadoc-send" },

  // "Ask the Navigator for an update" email (lead card, after the Wrap packet is submitted). Payload
  // { action: "preview"|"send", lead_id, send_id?, note?, test_mode? }; the recipient is the Navigator email saved on the
  // track, never in the payload. Declared in supabase/config.toml (deployed on merge).
  mcNavigatorUpdate: { edge: "mc-navigator-update" },

  // ── Stripe "Pay Online" payment links ─────────────────────────────────────
  // createInvoicePaymentLink — creates a one-off Stripe Payment Link for an
  // invoice's exact BALANCE (amount due), on that invoice's LLC connected
  // account (public.llc.stripe_connect_account_id, keyed by the TEXT llc_id
  // code), and stashes link.url / link.id / balance / 'unpaid' on the invoice.
  // Routed to a Supabase EDGE function (not an RPC) because it hits the Stripe
  // API over the network — SQL functions can't. No args mapper: the edge
  // function reads { invoice_id } directly. Graceful no-op for any LLC with no
  // connected account (returns { skipped:true, reason:'no_connect_account' });
  // idempotent (reuses the link while stripe_link_amount still equals balance).
  // The CRM stays the source of truth — this only creates the pay rail; it does
  // NOT send mail and does NOT mark anything paid (that's the webhook lane).
  // The "Pay Online" email button lives in the live invoice sender, the
  // "send-invoices" edge function (it builds + sends the Resend email;
  // "render-invoice-pdf" builds the PDF). send-invoices is invoked directly /
  // on a schedule, not through this dispatcher, so it needs no FUNCTION_ROUTES
  // entry. createInvoicePaymentLink (below) is the on-demand single-invoice
  // link creator that the app can call through this dispatcher.
  createInvoicePaymentLink: { edge: "createInvoicePaymentLink" },

  // get_invoice_pay_link(p_invoice_id uuid) returns jsonb — the STAFF-facing
  // "Get Pay Link" button behind the hosted checkout page (/pay/<token>). This
  // is the OTHER pay rail from createInvoicePaymentLink above: that one creates
  // a Stripe Payment Link on buy.stripe.com, this one returns our own hosted
  // checkout URL for LLCs with hosted_checkout_enabled = true.
  //
  // Routed as an RPC, NOT an edge function, and deliberately so: invoice_pay_link
  // is RLS-enabled with zero policies (service-role only), so the SECURITY
  // DEFINER function is what bridges it, and auth.uid() inside that function is
  // an unforgeable caller identity. An edge function with verify_jwt = true
  // would NOT be equivalent — the anon key shipped in the browser bundle is
  // itself a valid JWT. Same pattern as mint_autopay_enroll_link.
  //
  // COPY-ONLY: returns a URL, sends no email, writes nothing to the invoice.
  // Reuses the invoice's existing live token; mints only when there is none.
  // Returns { eligible:true, token, url, is_insurance, reused, invoice_number,
  // payer_canonical } | { eligible:false, reason } | { error:'not_authorized' }.
  getInvoicePayLink: {
    rpc: 'get_invoice_pay_link',
    args: (p = {}) => ({ p_invoice_id: p.invoice_id }),
  },

  // mint_autopay_enroll_link(p_resident_id uuid) returns jsonb. The same
  // pattern as getInvoicePayLink above and for the same reasons — SECURITY
  // DEFINER over autopay_enroll_link, which is RLS-enabled with zero policies —
  // except this one is keyed on the RESIDENT, not an invoice: autopay enrolls a
  // payer for a resident's future balances, so there is no invoice to hang it
  // on. COPY-ONLY: returns a URL, sends no email, charges nothing.
  //
  // Reuses the resident's existing live token; mints only when there is none.
  // Returns { success:true, token, llc_id, path, url, reused } |
  // { error:'not_authorized' | 'resident_not_found' | 'no_active_placement' |
  //   'hosted_checkout_disabled' | 'no_billing_email' }.
  //
  // TWO ARGUMENTS AS OF PR3a. The 1-arg version is dropped, not overloaded: it
  // minted a link that named a resident and no payer, and "charge the
  // resident's saved card" is ambiguous for the ~23% of residents who owe a
  // private-pay balance and a program balance at the same time. Callers must
  // now say WHICH payer, and get billing_profile_id from
  // listAutopayBillingProfiles below.
  //
  // EVERY PAYER TYPE MINTS. The category rule that shipped alongside the
  // binding ('private' only) is gone — MasterCare, CalAIM, Kaiser, ILS, ASC,
  // Alta, Sutter, Private Pay and Charity all enroll.
  // get_pni_pay_link(p_resident_id uuid, p_recipient_email text) returns jsonb —
  // the staff-facing "Get Pay Link" button on the PNI Outstanding report. Same
  // pattern and same reasoning as getInvoicePayLink above (SECURITY DEFINER over
  // pni_pay_link, which is RLS-enabled with zero policies), for the OTHER
  // payable: a resident's personal-needs running account rather than an invoice.
  //
  // The balance is never computed here or in the RPC — get_pni_pay_link reads
  // get_pni_outstanding, which is the single source of truth for
  // purchases-minus-deposits and derives llc_id off the placement chain.
  //
  // COPY-ONLY: returns a URL (https://sacseniorcarecrm.com/pay-pni/<token>),
  // sends no email. Reuses the resident's existing live token; mints only when
  // there is none, and those tokens never expire — they get printed into
  // statement PDFs families open months later.
  //
  // EMAIL IS OPTIONAL, NOT A GATE. The RPC used to return
  // { error: 'no_recipient_email' } and refuse to mint for a resident with none
  // on file; it no longer does, because a link that gets texted, handed over or
  // printed into a statement PDF needs no address to be useful. It always mints
  // and reports `needs_email` so the UI can NUDGE rather than block.
  //
  // p_recipient_email remains the ONE write besides the token: passing one saves
  // it to resident.responsible_party_email (the column get_pni_outstanding reads
  // as recipient_email), which also un-blocks that resident's PNI statement.
  //
  // Returns { eligible:true, token, url, reused, resident_name, facility_name,
  // llc_id, llc_name, owed, recipient_email, needs_email, email_saved } |
  // { eligible:false, reason } | { error:'not_authorized' }.
  getPniPayLink: {
    rpc: 'get_pni_pay_link',
    args: (p = {}) => ({
      p_resident_id: p.resident_id,
      p_recipient_email: p.recipient_email ?? null,
    }),
  },

  mintAutopayEnrollLink: {
    rpc: 'mint_autopay_enroll_link',
    args: (p = {}) => ({
      p_resident_id: p.resident_id,
      p_billing_profile_id: p.billing_profile_id,
    }),
  },

  // list_autopay_billing_profiles(p_resident_id uuid) returns setof. The
  // question SetUpAutopayButton has to answer before it can mint: WHICH payer
  // is this link for. Carries the SAME role gate as mint_autopay_enroll_link.
  //
  // RENAMED from list_autopay_eligible_profiles, and the old name is dropped
  // server-side rather than kept as a synonym. "Eligible" meant "category =
  // 'private'"; with that filter removed the word describes no subset. This
  // returns EVERY active, non-soft-deleted billing profile on the resident,
  // whatever the payer type, and payer_alias_category rides along so the picker
  // can show it as information rather than as a gate.
  //
  // SECURITY DEFINER because has_active_autopay reads resident_autopay, which is
  // RLS-enabled with zero policies and no grant to `authenticated`. That one
  // boolean is all that crosses the boundary: no Stripe ids, no method details,
  // no consent text.
  //
  // Rows: { billing_profile_id, payer_alias_id, payer_alias_name,
  //   payer_alias_category, billing_contact_name, billing_contact_type,
  //   payer_name, resolved_email, has_active_autopay }. An empty array means
  //   "no active billing profile", which is a legitimate answer and not an error.
  listAutopayBillingProfiles: {
    rpc: 'list_autopay_billing_profiles',
    args: (p = {}) => ({ p_resident_id: p.resident_id }),
  },

  // Payment receipt PDF — rendered by the read-only `render-payment-receipt`
  // Edge Function (pdf-lib, same branding as render-invoice-pdf). Routed as an
  // edge function: the raw call-site payload ({ payment_id, group_by_reference })
  // is passed straight through as the body. The function performs NO writes (no
  // inserts/updates/deletes, no storage upload) — it returns the PDF inline as
  // { ok, pdf_base64, filename, receipt_no }, so callers reuse the same
  // base64 -> blob -> open path the invoice PDF uses (InvoiceList).
  renderPaymentReceipt: { edge: "render-payment-receipt" },

  // fire_activation_incomplete_alert(p_resident_id uuid, p_resident_name text)
  //   returns jsonb. Call site (ActivationWizard) passes { resident_id,
  //   resident_name }. No dry-run param — this only inserts an alert row, so it
  //   always executes.
  fireActivationIncompleteAlert: {
    rpc: 'fire_activation_incomplete_alert',
    args: (p = {}) => ({
      p_resident_id: p.resident_id,
      p_resident_name: p.resident_name,
    }),
  },

  // trigger_unposted_funds_alert(p_payment_id uuid, p_llc_id, p_resident_id uuid,
  //   p_amount numeric, p_invoice_id uuid, p_facility_id uuid) returns jsonb.
  //   Call sites (PostPaymentDialog / PostPaymentSplitDialog / MobilePostPayment)
  //   pass { payment_id, llc_id, resident_id, amount, invoice_id, facility_id }.
  //   No dry-run param — this only inserts an alert row, so it always executes.
  triggerUnpositedFundsAlert: {
    rpc: 'trigger_unposted_funds_alert',
    args: (p = {}) => ({
      p_payment_id: p.payment_id,
      p_llc_id: p.llc_id,
      p_resident_id: p.resident_id,
      p_amount: p.amount,
      p_invoice_id: p.invoice_id,
      p_facility_id: p.facility_id,
    }),
  },

  // log_collection_effort(p_collection_case_id, p_contact_method, p_outcome,
  //   p_amount_collected, p_promised_amount, p_follow_up_date, p_contact_name,
  //   p_performed_by, p_invoice_id, p_notes, p_contact_date, p_dry_run).
  //   NOTE: PostgREST resolves overloads by exact named-argument set — these two
  //   names (p_collection_case_id / p_contact_method) must match the function
  //   signature exactly, or the whole call fails as "function not found."
  //   Call sites pass
  //   action_type (mapped to method) plus many extra fields the RPC doesn't
  //   take (contact_phone/email, payment_method, dispute_reason, ...) — those
  //   are dropped here; some are patched separately via entities.CollectionEffort.
  logCollectionEffort: {
    rpc: 'log_collection_effort',
    args: (p = {}) => ({
      p_collection_case_id: p.collection_case_id,
      p_contact_method: p.contact_method ?? p.action_type ?? null,
      p_outcome: p.outcome ?? null,
      p_amount_collected: p.amount_collected ?? null,
      p_promised_amount: p.amount_promised ?? null,
      p_follow_up_date: p.follow_up_date ?? null,
      p_contact_name: p.contact_name ?? null,
      p_performed_by: p.performed_by ?? null,
      p_invoice_id: p.invoice_id ?? null,
      p_notes: p.notes ?? null,
      p_contact_date: p.contact_date ?? null,
      p_dry_run: p.dry_run ?? true,
    }),
  },

  // run_collections_automation() — daily overdue->collection_case sweep. Restores
  // the deleted Base44 `collectionsAutomation`
  // (base44/functions/collectionsAutomation/entry.ts, removed in 9877260). Postgres
  // SECURITY DEFINER RPC; see src/database/migration-collections-automation.sql.
  // Takes no args. Creates one active case per resident with overdue invoices
  // (resident-summed balance, oldest computed due date, worst aging bucket, ported
  // priority) and refreshes ONLY rollup fields on an existing active case without
  // touching human-worked fields. No dry-run param — the run is non-destructive
  // (no deletes, no auto-close, never overwrites collector/follow-up/attempt data).
  // Returns jsonb { success, as_of_date, residents_evaluated, invoices_considered,
  // cases_created, cases_updated, ran_at } unchanged via { data }. NOT scheduled yet.
  collectionsAutomation: {
    rpc: 'run_collections_automation',
    args: () => ({}),
  },

  // ingest_bank_transactions(p_bank_account_id uuid, p_rows jsonb,
  //   p_statement_month text, p_dry_run boolean). Call sites import ONE row per
  //   invocation, so the single transaction is wrapped into a 1-element array.
  // PERSISTS by default (deliberate exception to the dry-run-safe rule above):
  // the invoke IS the final commit on both call sites (BankImport commitImport,
  // ManualBankTransactionDialog submit) — neither has a preview pass — so an
  // omitted dry_run means SAVE. An explicit dry_run:true still passes through.
  // mapResponse translates the batch-shaped RPC reply ({ ok, dry_run,
  // import_batch_id, inserted, skipped_dupes, errors, skipped, error_rows })
  // into the per-row { success, duplicate, error } shape both call sites read.
  // The final fallback is deliberately fail-safe: a row that "succeeded" under
  // dry-run reports success:false rather than falsely claiming it was saved.
  importBankTransaction: {
    rpc: 'ingest_bank_transactions',
    args: (p = {}) => {
      const { bank_account_id, statement_month, dry_run, ...row } = p;
      return {
        p_bank_account_id: bank_account_id,
        p_rows: [row],
        p_statement_month: statement_month ?? null,
        p_dry_run: dry_run ?? false,
      };
    },
    mapResponse: (result) => {
      if (!result || result.ok === false) {
        return {
          success: false,
          error: result?.error || 'import failed',
          import_batch_id: result?.import_batch_id,
        };
      }
      if ((result.errors ?? 0) >= 1) {
        return {
          success: false,
          error: result.error_rows?.[0]?.reason || 'row rejected',
          import_batch_id: result.import_batch_id,
        };
      }
      if ((result.skipped_dupes ?? 0) >= 1) {
        return { success: true, duplicate: true, import_batch_id: result.import_batch_id };
      }
      if ((result.inserted ?? 0) >= 1 && result.dry_run === false) {
        return { success: true, duplicate: false, import_batch_id: result.import_batch_id };
      }
      return {
        success: false,
        error: 'not persisted (dry-run)',
        import_batch_id: result?.import_batch_id,
      };
    },
  },

  // code_transaction(p_txn_id uuid, p_vendor_id uuid, p_category_id uuid,
  //   p_facility_id uuid, p_dry_run boolean). FLAG: call sites pass ONLY
  //   { bank_transaction_id }; the coding is pre-written to TransactionAllocation
  //   rows (multi-facility splits), so vendor/category/facility are null here and
  //   the RPC must read existing coding. See PR caveats.
  // PERSISTS by default (second deliberate exception to the dry-run-safe rule
  // above): the invoke is the final commit step of the coding flow on all three
  // call sites (ExpenseCoding, EditCodingModal, CodeTransactionSheet) — the
  // allocation rows are already written when it fires — so an omitted dry_run
  // means SAVE. An explicit dry_run:true still passes through.
  validateAndCodeTransaction: {
    rpc: 'code_transaction',
    args: (p = {}) => ({
      p_txn_id: p.bank_transaction_id,
      p_vendor_id: p.vendor_id ?? null,
      p_category_id: p.category_id ?? null,
      p_facility_id: p.facility_id ?? null,
      p_dry_run: p.dry_run ?? false,
    }),
  },

  // ── Deposit reconciliation (money-in: link a bank deposit to an
  // ALREADY-POSTED payment, e.g. a check posted on arrival or a legacy QB
  // payment). Both RPCs return jsonb; the invoke wrapper returns { data: <jsonb> }
  // so call sites read res.data.ok / res.data.error / res.data.payments_unlinked.
  // A business { ok:false, error } comes back INSIDE data and is NOT thrown.
  //   reconcile_deposit_to_payment(p_deposit_id, p_payment_id) — guards server
  //     side (deposit open, payment unlinked + not soft-deleted); creates no
  //     payment/allocation, touches no invoice.
  //   unreconcile_deposit(p_deposit_id) — clears the link (NEVER deletes the
  //     payment), returns the deposit to status='pending_coding'.
  reconcileDepositToPayment: {
    rpc: 'reconcile_deposit_to_payment',
    args: (p = {}) => ({ p_deposit_id: p.deposit_id, p_payment_id: p.payment_id }),
  },
  unreconcileDeposit: {
    rpc: 'unreconcile_deposit',
    args: (p = {}) => ({ p_deposit_id: p.deposit_id }),
  },

  // edit_payment_amount(p_payment_id uuid, p_new_amount numeric, p_reason text)
  // returns jsonb. Atomic VOID + REPOST of a single-invoice, non-bank-matched
  // payment, recomputing invoice balance/amount_paid/status FROM the SUM of live
  // payments (self-healing). Business guards (payment soft-deleted, held cash,
  // reconciled bank match, non-positive amount) come back as { ok:false, error }
  // INSIDE data and are NOT thrown — the call site (EditPaymentDialog) reads
  // res.data.ok / res.data.error / res.data.new_balance. See
  // supabase/migrations/20260630000000_edit_payment_amount_rpc.sql. The caller
  // MUST call syncCollectionBalanceFromInvoices(residentId) after { ok:true }.
  editPaymentAmount: {
    rpc: 'edit_payment_amount',
    args: (p = {}) => ({
      p_payment_id: p.payment_id,
      p_new_amount: p.new_amount,
      p_reason: p.reason ?? null,
    }),
  },

  // mark_invoice_delivered — signature inferred from the two call-site payloads
  // ({ invoice_id, home_admin_email?, notes? }).
  markInvoiceManualDelivered: {
    rpc: 'mark_invoice_delivered',
    args: (p = {}) => ({
      p_invoice_id: p.invoice_id,
      p_home_admin_email: p.home_admin_email ?? null,
      p_notes: p.notes ?? null,
    }),
  },
  markInvoiceManuallyDelivered: {
    rpc: 'mark_invoice_delivered',
    args: (p = {}) => ({
      p_invoice_id: p.invoice_id,
      p_home_admin_email: p.home_admin_email ?? null,
      p_notes: p.notes ?? null,
    }),
  },

  // Invoice send / resend. The app's "Send Now" and "Resend"/"Retry" buttons
  // (InvoiceDeliveryActions, QueuedInvoiceFlush, ReportResultsTable) call
  // invoke("resendInvoice", { invoice_id, sendNow }). The live sender is the
  // `send-invoices` EDGE function — it builds the PDF via render-invoice-pdf on
  // the fly (no pre-existing pdf_url required) and sends through Resend. That
  // function has no dispatcher route of its own because it also runs on a
  // schedule; resendInvoice is the on-demand port. Routed as `fn` (not a plain
  // `edge`) because the two modes hit different backends:
  //   sendNow:true  → immediate REAL send of this one invoice. Per the
  //     send-invoices input contract, { invoice_id, force_real:true } targets a
  //     single id and turns OFF the sandbox for it (a force_real sweep with no id
  //     is refused server-side). It returns { ok, sent, failed, results:[{ number,
  //     status, error?, resend_id? }] }; we normalize that to the { success, error }
  //     shape the call sites read (res.data.success / res.data.error).
  //   sendNow:false → reschedule for the scheduled sweep. The sweep selects
  //     delivery_status='queued' with a due scheduled_send_at (<= now), so we set
  //     exactly those columns; ~+15 min matches the "rescheduled for 15 minutes"
  //     toast. Mirrors the direct-entity-update pattern in handleCancel.
  resendInvoice: {
    fn: async (p = {}) => {
      if (!p.invoice_id) throw new Error('resendInvoice: invoice_id required');
      // Send through the live sender. Two modes share this path:
      //   sendNow (first send)  → force_real:true, the pre-existing "Send Now"
      //     contract: bypass app_config.email_sandbox for this one invoice.
      //     UNCHANGED — Send Now, QueuedInvoiceFlush and InvoiceFormDialog's
      //     "Save & Resend" all rely on it.
      //   resend                → NO force_real, so the send respects
      //     app_config.email_sandbox like every other send path (while the
      //     sandbox is on it is redirected to bookkeeping, not the payer), plus
      //     require_prior_send:true so send-invoices 422s a resend of an invoice
      //     that has no prior email send.
      if (p.sendNow || p.resend) {
        const { data, error } = await supabase.functions.invoke('send-invoices', {
          body: {
            invoice_id: p.invoice_id,
            ...(p.sendNow ? { force_real: true } : {}),
            ...(p.resend ? { require_prior_send: true } : {}),
            // confirm_resend bypasses the server's repeat-send guard. It is sent
            // ONLY when the caller explicitly confirmed a resend (p.confirmResend,
            // set by InvoiceDeliveryActions' Resend button after its "already
            // emailed on <date>, send again?" dialog). Send Now and every other
            // caller leave it off, so the guard can 409 a duplicate.
            ...(p.confirmResend ? { confirm_resend: true } : {}),
          },
        });
        if (error) {
          // The repeat-send guard answers 409 { code:"already_sent", sent_at }.
          // Surface it as a structured, non-destructive result so the caller can
          // show a plain "already emailed" toast rather than a scary error. The
          // body (on error.context) can be read only once.
          const body = await readFunctionErrorBody(error);
          if (body && (body.code === 'already_sent' || body.code === 'possibly_sent')) {
            // 'already_sent' = a definite prior send (formatted date message).
            // 'possibly_sent' = an unknown outcome / parked invoice; surface the
            // server's own plain message. Both are non-destructive results the
            // caller resolves through the "send it again?" confirm path.
            return {
              success: false,
              alreadySent: body.code === 'already_sent',
              code: body.code,
              sent_at: body.sent_at ?? null,
              error: body.code === 'already_sent' ? alreadyEmailedMessage(body.sent_at) : (body.error || 'A previous send may have gone out — not sent again.'),
            };
          }
          // A non-2xx (e.g. the 422 "no prior send" guard) surfaces as a
          // FunctionsHttpError whose JSON body is only reachable via error.context.
          const msg = (body && body.error) || await readFunctionError(error, 'send failed');
          return { success: false, error: msg };
        }
        const result = Array.isArray(data?.results) ? data.results[0] : null;
        if (data?.ok && (data.sent ?? 0) >= 1) {
          // Surface the effective sandbox state so the caller can say where the
          // mail actually went. A sandbox send is redirected to bookkeeping, NOT
          // the payer — reporting it as a plain success would be misleading.
          return {
            success: true,
            resend_id: result?.resend_id ?? null,
            sandbox: data?.sandbox === true && !p.sendNow,
          };
        }
        return {
          success: false,
          error: result?.error || result?.status || data?.error || 'send failed',
        };
      }
      const scheduled_send_at = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await supabaseEntities.AccountingInvoice.update(p.invoice_id, {
        delivery_status: 'queued',
        scheduled_send_at,
      });
      return { success: true, scheduled_send_at };
    },
  },

  // ── Resident-notes follow-up actions ──────────────────────────────────────
  // These RPCs return jsonb; business outcomes come back INSIDE the result as
  // { error: '...' } (e.g. manager_approval_required / max_snoozes) or as data
  // ({ users }, { notified_author }). The invoke wrapper returns { data: <jsonb> }
  // unchanged, so the UI reads r.data.error / r.data.users / r.data.notified_author.
  // A business { error } is NOT a transport error and is never thrown.
  listAssignableNoteUsers: {
    rpc: 'note_assignable_users',
    args: () => ({}),
  },
  completeFollowUp: {
    rpc: 'note_complete_follow_up',
    args: (p = {}) => ({
      p_follow_up_id: p.follow_up_id,
      p_completion_reply: p.completion_reply ?? null,
    }),
  },
  snoozeFollowUp: {
    rpc: 'note_snooze_follow_up',
    args: (p = {}) => ({
      p_follow_up_id: p.follow_up_id,
      p_new_due_date: p.new_due_date,
      p_reason_code: p.reason_code,
      p_reason_text: p.reason_text ?? null,
    }),
  },
  requestSnoozeApproval: {
    rpc: 'note_request_snooze_approval',
    args: (p = {}) => ({
      p_follow_up_id: p.follow_up_id,
    }),
  },
  // A manager approves or declines one more snooze. Returns { success:true, approved } | { error }.
  decideSnoozeApproval: {
    rpc: 'note_decide_snooze_approval',
    args: (p = {}) => ({
      p_follow_up_id: p.follow_up_id,
      p_approve: p.approve === true,
      p_note: p.note ?? null,
    }),
  },
  // Reassign to a user OR a role (exactly one; the other column is NULLed by the function, which also writes the
  // 'reassigned' snooze_history entry). Returns { success:true } | { error:'...' } (not_authorized / assignee_not_found / ...).
  reassignFollowUp: {
    rpc: 'note_reassign_follow_up',
    args: (p = {}) => ({
      p_follow_up_id: p.follow_up_id,
      p_new_assignee_user_id: p.new_assignee_user_id ?? null,
      p_new_assignee_role: p.new_assignee_role ?? null,
    }),
  },
  // Pin / unpin. Same gate as editNote (author within 24h, or app_manager / executive_director / admin).
  // Returns { success:true } | { error:'...' }. Replaces the old direct update of resident_note.pinned.
  pinNote: {
    rpc: 'note_set_pinned',
    args: (p = {}) => ({
      p_note_id: p.note_id,
      p_pinned: p.pinned,
    }),
  },
  softDeleteNote: {
    rpc: 'note_soft_delete',
    args: (p = {}) => ({
      p_note_id: p.note_id,
    }),
  },
  // Body-only edit. note_edit returns jsonb: { success:true } | { error:'...' }
  // (not_authorized / note_deleted / empty_body) | { success:true, unchanged:true }.
  // RBAC is re-checked server-side; the business { error } is read off r.data.error.
  editNote: {
    rpc: 'note_edit',
    args: (p = {}) => ({
      p_note_id: p.note_id,
      p_body: p.body,
    }),
  },
  // Undo a soft-delete. note_restore returns jsonb: { success:true } |
  // { error:'...' } (not_authorized / note_not_found) | { success:true,
  // already_active:true }. RBAC (author OR app_manager/executive_director/
  // admin, no time window; accounting_manager removed 2026-12-11) is re-checked server-side; the
  // business { error } is read off r.data.error. Reopens ONLY the follow-ups
  // this delete cancelled (cancelled_reason='note_deleted').
  restoreNote: {
    rpc: 'note_restore',
    args: (p = {}) => ({
      p_note_id: p.note_id,
    }),
  },

  // ── User management ───────────────────────────────────────────────────────
  // list_all_users() returns { users: [...] } as jsonb; the invoke wrapper
  // returns { data: <jsonb> } so the admin pages read res.data.users.
  listAllUsers: {
    rpc: 'list_all_users',
    args: () => ({}),
  },

  // list_audit_log(p_date_from timestamptz, p_date_to timestamptz, p_actor text,
  //   p_resident_id uuid, p_entity_type text, p_action text, p_source text,
  //   p_search text, p_limit int default 50, p_offset int default 0) returns jsonb
  //   { total_count, rows: [...] }. SECURITY INVOKER — RLS (_can_read_audit_log)
  //   restricts reads to executive_director / app_manager / it_department /
  //   compliance_manager. Powers the Audit Log Viewer (/audit-log); read-only.
  //   The invoke wrapper returns { data: <jsonb> } so the page reads
  //   res.data.total_count / res.data.rows. Empty filters pass through as null.
  listAuditLog: {
    rpc: 'list_audit_log',
    args: (p = {}) => ({
      p_date_from: p.date_from ?? null,
      p_date_to: p.date_to ?? null,
      p_actor: p.actor ?? null,
      p_resident_id: p.resident_id ?? null,
      p_entity_type: p.entity_type ?? null,
      p_action: p.action ?? null,
      p_source: p.source ?? null,
      p_search: p.search ?? null,
      p_limit: p.limit ?? 50,
      p_offset: p.offset ?? 0,
    }),
  },
  // record_face_sheet_access(p_resident_id text) returns jsonb { ok, resident_id }.
  //   Writes ONE append-only audit_log row with event_category='access' and
  //   action='face_sheet_generated' when a resident face sheet is generated.
  //   SECURITY DEFINER — audit_log has no insert grant for `authenticated`, and
  //   the actor / timestamp / IP / user-agent are all resolved server-side from
  //   auth.uid() exactly as record_audit_event() does, so nothing about the row
  //   is client-supplied except the resident id. Called via logFaceSheetGenerated()
  //   (src/lib/faceSheetAudit.js); fire-and-forget.
  recordFaceSheetAccess: {
    rpc: 'record_face_sheet_access',
    args: (p = {}) => ({ p_resident_id: p.resident_id ?? null }),
  },
  // list_internal_chat_users() returns { users: [...] } as jsonb; no role gate,
  // so internal chat works for every authenticated user. Read as res.data.users.
  listInternalChatUsers: { rpc: 'list_internal_chat_users', args: () => ({}) },
  // Inbox management — bulk trash (soft delete / restore) and permanent delete.
  bulkSetThreadDeleted: { rpc: 'bulk_set_thread_deleted', args: (p = {}) => ({ p_ids: p.ids, p_deleted: p.deleted }) },
  bulkDeleteThreadsPermanent: { rpc: 'bulk_delete_threads_permanent', args: (p = {}) => ({ p_ids: p.ids }) },
  // Inbox management — bulk junk (spam) toggle and move-to-folder/label.
  bulkSetThreadJunk: { rpc: 'bulk_set_thread_junk', args: (p = {}) => ({ p_ids: p.ids, p_junk: p.junk }) },
  bulkSetThreadFolder: { rpc: 'bulk_set_thread_folder', args: (p = {}) => ({ p_ids: p.ids, p_folder_id: p.folder_id ?? null }) },
  // Inbox management — create / delete a custom folder (label registry).
  createFolder: { rpc: 'create_folder', args: (p = {}) => ({ p_name: p.name }) },
  deleteFolder: { rpc: 'delete_folder', args: (p = {}) => ({ p_folder_id: p.folder_id }) },
  updateUserName: {
    rpc: 'update_user_name',
    args: (p = {}) => ({
      p_user_id: p.userId,
      p_first_name: p.firstName,
      p_last_name: p.lastName,
      p_full_name: p.fullName,
    }),
  },
  // update_user_signature(p_html text) — sets the caller's email_signature.
  updateUserSignature: { rpc: 'update_user_signature', args: (p = {}) => ({ p_html: p.html }) },
  updateUserProfilePicture: {
    rpc: 'update_user_profile_picture',
    args: (p = {}) => ({
      p_user_id: p.userId,
      p_profile_picture_url: p.profilePictureUrl,
    }),
  },

  // ── Impersonation ("View As") ─────────────────────────────────────────────
  // These RPCs return jsonb; the invoke wrapper returns { data: <jsonb> } so the
  // client reads res.data.users / res.data.target / res.data.log_id. A business
  // { error } comes back inside data and is NOT thrown.
  listImpersonationCandidates: {
    rpc: 'list_impersonation_candidates',
    args: () => ({}),
  },
  getImpersonationContext: {
    rpc: 'get_impersonation_context',
    args: (p = {}) => ({ p_target_id: p.target_id }),
  },
  startImpersonation: {
    rpc: 'start_impersonation',
    args: (p = {}) => ({ p_target_id: p.target_id }),
  },
  stopImpersonation: {
    rpc: 'stop_impersonation',
    args: (p = {}) => ({ p_log_id: p.log_id }),
  },
  logImpersonationPageView: {
    rpc: 'log_impersonation_page_view',
    args: (p = {}) => ({ p_log_id: p.log_id, p_path: p.path }),
  },

  // ── The ONE PIN (6 digits; see src/lib/pinPolicy.js) ─────────────────────
  // The names say SSN for history only. Since 20261007021931 these four RPCs
  // are pass-throughs to the shared PIN in sensitive_doc_pin: one PIN, one
  // 5-try / 15-minute lockout and one exec reset for SSNs, tax IDs, Admin
  // Personnel secrets, facility passwords and every locked document.
  // These RPCs return jsonb; the invoke wrapper returns { data: <jsonb> } so the
  // UI reads res.data.can_access / has_pin / locked / locked_until / error /
  // attempts_remaining. A business { error: 'INVALID_PIN' | 'LOCKED' |
  // 'PIN_NOT_SET' } comes back inside data and is NOT thrown.
  // (revealSSN / editSSN / saveStaffTaxId / saveVendorTaxId are routed to the
  // deployed SSN-vault RPCs below; encryptSSN remains UNROUTED — every call to
  // it throws, so no call site may depend on it. As of this change there are
  // none left.)
  getSSNPinStatus: {
    rpc: 'get_ssn_pin_status',
    args: () => ({}),
  },
  setSSNPin: {
    rpc: 'set_ssn_pin',
    args: (p = {}) => ({
      p_current_pin: p.current_pin ?? null,
      p_new_pin: p.new_pin,
    }),
  },
  verifySSNPin: {
    rpc: 'verify_ssn_pin',
    args: (p = {}) => ({
      p_pin: p.pin,
      p_resident_id: p.resident_id ?? null,
      p_document_id: p.document_id ?? null,
      p_vendor_id: p.vendor_id ?? null,
    }),
  },
  // Exec-only PIN reset. This CLEARS the target user's PIN (and their attempt
  // counter / lockout) — it does NOT set one, so no PIN value crosses the wire.
  // Gated on is_exec() server-side; a caller who fails that gets a business
  // { error: 'not_authorized' } inside data rather than a thrown error.
  adminResetSSNPin: {
    rpc: 'admin_reset_ssn_pin',
    args: (p = {}) => ({ p_user_id: p.user_id }),
  },
  revealSSN: {
    rpc: 'reveal_ssn',
    args: (p = {}) => ({
      p_pin: p.pin,
      p_encrypted: p.encrypted,
      p_resident_id: p.resident_id ?? null,
      p_policy_id: p.policy_id ?? null,
      p_staff_id: p.staff_id ?? null,
    }),
  },
  editSSN: {
    rpc: 'edit_ssn',
    args: (p = {}) => ({
      p_pin: p.pin,
      p_new_ssn: p.new_ssn,
      p_resident_id: p.resident_id ?? null,
      p_policy_id: p.policy_id ?? null,
      p_staff_id: p.staff_id ?? null,
    }),
  },
  // The SAVING counterpart to editSSN. edit_ssn() only ENCRYPTS and hands the
  // ciphertext back — it writes nothing — so a caller that trusts it alone
  // reports success while the number never lands anywhere. save_staff_tax_id()
  // is the one that PERSISTS: it verifies the PIN (same 3-strike lockout),
  // requires p_tax_id_type in ssn|itin|ein and exactly 9 digits, encrypts, and
  // writes vendor.tax_id_encrypted / tax_id_last4 / tax_id_type PLUS
  // staff.tax_id_last4 / tax_id_type in ONE transaction, logging to
  // ssn_access_log. Returns { success, last4, vendor_id, tax_id_type } or a
  // business { error: 'not_authorized' | 'PIN_NOT_SET' | 'LOCKED' |
  // 'INVALID_PIN' (with attempts_remaining) | 'tax_id_type_required' |
  // 'no_linked_vendor' | 'Tax ID must be exactly 9 digits' } INSIDE data —
  // not thrown — so the caller MUST branch on res.data.error.
  saveStaffTaxId: {
    rpc: 'save_staff_tax_id',
    args: (p = {}) => ({
      p_pin: p.pin,
      p_staff_id: p.staff_id,
      p_new_tax_id: p.tax_id,
      p_tax_id_type: p.tax_id_type,
    }),
  },
  // The vendor-side twin of saveStaffTaxId, for the 1099 payees that have no
  // staff record at all (an LLC, a company) — the Vendors screen is the only
  // place their number can be entered. Gated on BOTH _can_access_ssn() AND
  // has_finance_access(); same PIN + 3-strike lockout, same ssn|itin|ein and
  // 9-digit rules. Writes vendor.tax_id_encrypted / tax_id_last4 / tax_id_type
  // and mirrors last4 + type to the linked staff row when vendor.staff_id is
  // set. Returns { success, last4, staff_id, tax_id_type } or a business
  // { error: 'not_authorized' | 'PIN_NOT_SET' | 'LOCKED' | 'INVALID_PIN' (with
  // attempts_remaining) | 'tax_id_type_required' | 'vendor_not_found' |
  // 'Tax ID must be exactly 9 digits' } INSIDE data — not thrown.
  saveVendorTaxId: {
    rpc: 'save_vendor_tax_id',
    args: (p = {}) => ({
      p_pin: p.pin,
      p_vendor_id: p.vendor_id,
      p_new_tax_id: p.tax_id,
      p_tax_id_type: p.tax_id_type,
    }),
  },

  // ── Administrative Personnel (executive-only) ─────────────────────────────
  // admin_personnel carries a `SELECT ... USING (false)` policy: a direct select
  // returns ZERO rows for EVERYONE, by design. The list MUST come from
  // get_admin_personnel(), which is SECURITY DEFINER, omits every *_encrypted
  // column, adds has_ssn / has_bank_account / has_bank_routing so the UI can say
  // whether a number is on file, and writes an access record to audit_log on
  // every call. It raises 42501 (thrown by the wrapper) for non-execs.
  //
  // NOTE the shape difference from the RPCs above: this one is a
  // `RETURNS TABLE`, so supabase.rpc resolves to an ARRAY of rows, not jsonb.
  getAdminPersonnel: {
    rpc: 'get_admin_personnel',
    args: (p = {}) => ({ p_reason: p.reason ?? null }),
  },
  // Secret read/write for admin_personnel. p_field is 'ssn' | 'bank_account' |
  // 'bank_routing'. Both return jsonb, so the invoke wrapper hands it back as
  // { data: <jsonb> } and a business { error: 'PIN_NOT_SET' | 'LOCKED' |
  // 'INVALID_PIN' | 'nothing_on_file' | 'not_authorized' | 'bad_field' } arrives
  // INSIDE data and is NOT thrown — the caller must branch on res.data.error.
  // Every attempt is logged to ssn_access_log server-side; 3 wrong PINs lock the
  // user out for 15 minutes.
  revealAdminSecret: {
    rpc: 'reveal_admin_secret',
    args: (p = {}) => ({ p_pin: p.pin, p_id: p.id, p_field: p.field }),
  },
  saveAdminSecret: {
    rpc: 'save_admin_secret',
    args: (p = {}) => ({ p_pin: p.pin, p_id: p.id, p_field: p.field, p_value: p.value }),
  },

  // Outbound communications send. Routed to a Supabase EDGE function (not an
  // RPC) because sending hits Resend over the network — SQL functions can't.
  // No args mapper: the raw call-site payload (type / to_email / from_email /
  // from_display_name / reply_to_email / thread_id / conversation_id / text /
  // body_html / subject / cc / bcc / attachment_urls) is passed straight
  // through as the edge function body.
  crmSendMessage: { edge: "crm-send-messages" },
  getCommunicationAttachmentUrl: { edge: "get-communication-attachment-url" },

  // End-of-period timesheet recaps (/timesheets "Send recaps"). Routed to the
  // existing send-period-recaps EDGE function (it composes + queues caregiver
  // summary emails, which a cron then delivers staggered — SQL can't send mail).
  // No args mapper: the raw call-site payload is passed straight through as the
  // body. The screen calls it twice — { action:'preview', period_start,
  // period_end, scope, ... } to show what would send / what's blocked, then
  // { action:'queue', ... } to enqueue. The edge JSON body is returned unchanged
  // via { data } (preview: { ok, ready_count, ready, blocked_count, blocked,
  // already_sent_count, already }; queue: the returned note + counts).
  sendPeriodRecaps: { edge: "send-period-recaps" },

  // Timesheet PDF downloads (/timesheets). Routed to the read-only
  // render-timesheet-pdf EDGE function (renders with pdf-lib, uploads to the
  // PRIVATE `timesheets` bucket, and returns a 7-day signed URL). No args
  // mapper: the raw call-site payload is passed straight through as the body —
  // either { type:'daily', timecard_id } for one signed day, or
  // { type:'period', staff_id, llc_id, period_start, period_end } for one
  // caregiver's pay-period sheet at one LLC. The edge JSON body is returned
  // unchanged via { data }: { ok, path, signed_url } on success, or
  // { ok:false, error } (e.g. error:'no_days_worked') on failure. Callers must
  // always open the returned signed_url — never build a storage URL by hand.
  renderTimesheetPdf: { edge: "render-timesheet-pdf" },

  // MasterCare move-in notification email. Routed to a Supabase EDGE function
  // (not an RPC) because sending hits Resend over the network. No args mapper:
  // the edge function reads the raw call-site payload (to / bcc / subject /
  // text / attachment_url / attachment_filename / resident_id) directly, and
  // returns { success, error } as the wizard's handleSend expects.
  sendMCNotificationEmail: { edge: "send-mc-notification" },

  // mark_thread_read(p_thread_id uuid) — per-user thread read-state upsert.
  markThreadRead: { rpc: 'mark_thread_read', args: (p = {}) => ({ p_thread_id: p.thread_id }) },

  // Invoice PDF — generated CLIENT-SIDE with jsPDF (no SQL/edge function exists for
  // it). Read-only: fetches the invoice + related rows through the entities adapter,
  // then builds the base64 PDF in-browser. Returns { pdf_base64, ... } so the
  // existing view (InvoiceList) and download (ManualDeliveryQueue) callers — which
  // read res.data.pdf_base64 — keep working unchanged. Does NOT create, number, or
  // send anything.
  generateInvoiceDocument: {
    fn: async ({ invoice_id }) => {
      const invoice = (await supabaseEntities.AccountingInvoice.filter({ id: invoice_id }))[0];
      if (!invoice) throw new Error(`Invoice ${invoice_id} not found`);
      const facility = invoice.facility_id
        ? (await supabaseEntities.Facility.filter({ id: invoice.facility_id }))[0] || null
        : null;
      const billingEntity = facility?.billing_entity_id
        ? (await supabaseEntities.BillingEntity.filter({ id: facility.billing_entity_id }))[0] || null
        : null;
      const resident = invoice.resident_id
        ? (await supabaseEntities.Resident.filter({ id: invoice.resident_id }))[0] || null
        : null;
      const lineItems = (await supabaseEntities.InvoiceLineItem.filter({ invoice_id })) || [];
      const payerAlias = invoice.payer_alias_id
        ? (await supabaseEntities.PayerAlias.filter({ id: invoice.payer_alias_id }))[0] || null
        : null;
      // Remit-to block on the PDF. Matched on the TEXT column `llc_id`
      // (LLC-NNNN), not the row uuid — invoice.llc_id carries the canonical
      // code. Null llc_id passes null through; the generator falls back to the
      // existing remit name and never throws.
      const llc = invoice.llc_id
        ? (await supabaseEntities.LLC.filter({ llc_id: invoice.llc_id }))[0] || null
        : null;
      // "What is owed" block: the SAME loader the emailed PDF uses
      // (render-invoice-pdf / send-invoices), run with the signed-in user's
      // client. Never throws — any failure returns null and the PDF renders
      // without the block, as before.
      const arrears = await loadArrearsBlock(supabase, invoice);
      const pdf_base64 = buildInvoicePdfBase64({ invoice, facility, billingEntity, resident, lineItems, payerAlias, llc, arrears });
      return {
        pdf_base64,
        invoice_id,
        invoice_number: invoice.number,
        total: invoice.total,
        delivery_email: invoice.delivery_email,
      };
    },
  },

  // Resident Account Statement PDF — generated CLIENT-SIDE with jsPDF (no
  // SQL/edge function). Read-only. Callers (StatementsTab, MobileResidentStatement)
  // send a PRE-BUILT view model (`statement` = buildAccountStatement output:
  // charges / payments / outstanding / totals) plus header display fields. We
  // fetch only the resident (for the Bill To name/address) and hand everything to
  // the generator verbatim — NO recomputation. The letterhead is the billing
  // ORGANISATION, never a facility, so no facility lookup happens here.
  // Does NOT email, recompute balances, or touch any other billing function.
  generateStatementDocument: {
    fn: async (p) => {
      const resident = p.resident_id
        ? (await supabaseEntities.Resident.filter({ id: p.resident_id }))[0] || null
        : null;
      const doc = generateStatementPdf({
        resident,
        billTo: p.bill_to || null,
        statementDate: p.statement_date || null,
        statement: p.statement,
      });
      return {
        pdf_base64: doc.output('datauristring').split(',')[1],
        statement_number: p.statement_number,
      };
    },
  },
};

// Backend functions: route known names to a Supabase RPC; fail LOUD on the
// rest. Returning Base44's `{ data }` shape keeps `res.data` call sites working.
// An unrouted name throws (rather than silently returning {data:null}) so a
// missing port surfaces immediately instead of corrupting UI state.
const supabaseFunctions = {
  invoke: async (name, payload = {}) => {
    const route = FUNCTION_ROUTES[name];
    if (!route) {
      console.error(
        `[strangler] backend function '${name}' has no Supabase RPC route; refusing to silently no-op.`,
      );
      throw new Error(
        `[strangler] backend function '${name}' is not available off-platform (no RPC route)`,
      );
    }
    const args = route.args ? route.args(payload) : payload;
    if (route.edge) {
      const { data, error } = await supabase.functions.invoke(route.edge, { body: args });
      if (error) throw error;
      return { data: route.mapResponse ? route.mapResponse(data) : data };
    }
    if (route.fn) {
      return { data: await route.fn(args) };
    }
    const { data, error } = await supabase.rpc(route.rpc, args);
    if (error) throw error;
    return { data: route.mapResponse ? route.mapResponse(data) : data };
  },
};

export const base44 = new Proxy(base44Client, {
  get(target, prop, receiver) {
    if (prop === 'entities') return supabaseEntities;
    if (prop === 'auth') return supabaseAuth;
    if (prop === 'functions') return supabaseFunctions;
    return Reflect.get(target, prop, receiver);
  },
});
