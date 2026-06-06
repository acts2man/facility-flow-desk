import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

/**
 * runPayeeAutoMatch — Phase 1b-2a-i payment auto-match engine.
 *
 * Links cleared outbound BankTransactions to a Vendor (writes
 * payee_vendor_id) using two mechanisms in priority order:
 *
 *   1A) CHECK match (numbered) — same bank_account_id + same normalized
 *       check_number + amount equal → that CheckRegister entry's
 *       vendor_id. Highest confidence.
 *
 *   1B) CHECK match (numberless) — when the bank row has no check_number
 *       but the description matches /\bCHECK\b/i (Wells Fargo's bare
 *       "CHECK" / "CASHED CHECK" / "DEPOSITED OR CASHED CHECK" rows):
 *       match outstanding CheckRegister by (bank_account_id + exact
 *       amount + check_date within CHECK_DATE_WINDOW_DAYS BEFORE
 *       transaction_date). Two-write commit + register flip same as 1A.
 *       Multiple same-amount candidates → needs_review with candidate
 *       labels enriched with check_number + check_date so the OM can
 *       distinguish them.
 *
 *   2) ACH-TAIL match — extract the trailing 4 digits after the "to "
 *      prefix + one-or-more "#" in the description (Chase ACH context);
 *      if exactly one active Vendor has that tail in ach_account_last4,
 *      link.
 *
 *   3) NAME match (Phase 1b-2b) — three sub-paths in priority order:
 *      (a) Learned alias: normalized full description equals a Vendor's
 *          payment_aliases entry → confident, mechanism "name_alias".
 *      (b) Name extraction + exact: pull payee name from WF Direct Pay
 *          and Zelle patterns, normalize, exact-match against active
 *          Vendor.display_name → confident, mechanism "name_exact".
 *          On confident the normalized description is appended to that
 *          Vendor's payment_aliases so sub-path (a) catches future
 *          identical descriptions instantly (the learning step).
 *      (c) Fuzzy: trailing-stopword strip ({payroll, pay, balance}) then
 *          substring both directions. Always routes to needs_review even
 *          when exactly 1 candidate, so the human confirms and the alias
 *          is learned cleanly via learn_alias_from_description.
 *
 * Three-state model per docs/PAYMENT_1099_ARCHITECTURE.md §4. Only the
 * CONFIDENT state writes; NEEDS_REVIEW and UNMATCHED return their
 * candidates/notes and wait for a human (the /payee-matching review
 * surface).
 *
 * Identity ≠ classification per §6: this engine sets payee_vendor_id
 * only — it never sets category_id. Category is decided at coding time.
 *
 * Request body (all optional):
 *   {
 *     "bank_transaction_ids": ["..."],   // explicit selection (used for
 *                                        // committing per-row review picks);
 *                                        // when omitted, scans all unmatched
 *                                        // outbound transactions
 *     "dry_run": true,                   // default false; true = no writes
 *     "force_vendor_id": "...",          // optional, only meaningful when
 *                                        // bank_transaction_ids has length 1;
 *                                        // commits a human-picked Vendor for a
 *                                        // NEEDS_REVIEW row from the UI
 *     "learn_alias_from_description": true,  // optional, only meaningful
 *                                        // for name-match force_vendor_id
 *                                        // picks. Appends the normalized
 *                                        // BankTransaction.description to
 *                                        // the picked Vendor's payment_aliases
 *                                        // so the next sight of the same
 *                                        // description hits sub-path (a).
 *     "force_register_id": "..."         // optional, only meaningful when
 *                                        // bank_transaction_ids has length 1;
 *                                        // commits a human-picked CheckRegister
 *                                        // entry — resolves vendor from the
 *                                        // register, sets BT.payee_vendor_id,
 *                                        // AND flips the register entry to
 *                                        // cleared. Used by check needs_review
 *                                        // picks where multiple same-vendor
 *                                        // candidates exist.
 *   }
 *
 * Check number normalization: register stores as a string (leading-zero
 * preserving — "0042"); bank CSV may give "42" or "0042". We compare via
 * normalizeCheckNumber() (strip leading zeros, keep "0" if all-zero) so
 * leading-zero differences never produce a false UNMATCHED.
 */

// Outer bound for the numberless check-matcher's date window: a check
// can only clear AFTER it's written, and almost always within ~6 weeks.
// Named so it's tunable without grepping for a magic number.
const CHECK_DATE_WINDOW_DAYS = 45;

function normalizeCheckNumber(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, "");
  if (!digits) return null;
  const stripped = digits.replace(/^0+/, "");
  return stripped === "" ? "0" : stripped;
}

function extractCheckNumberFromDescription(desc: string | null | undefined): string | null {
  if (!desc) return null;
  const m = /(?:^|[^\d])CHECK\s*#?\s*(\d+)/i.exec(desc);
  return m ? m[1] : null;
}

function extractAchTail(desc: string | null | undefined): string | null {
  if (!desc) return null;
  // Requires the "to " prefix immediately before the "#"+tail block. This
  // is the Chase ACH/payroll context ("...PAYMENT 11217851031 to #######0771").
  // The "to " anchor deliberately rejects "#NNNN" tokens embedded in
  // merchant names ("WM SUPERCENTER #2735", "IHOP #0649") which would
  // otherwise produce noise tails. Conservative: better to miss than
  // mis-extract.
  const m = /\bto\s+#+(\d{4})\b/i.exec(desc);
  return m ? m[1] : null;
}

// Day-difference helper for the numberless check window. Returns the
// signed integer number of days from `earlier` to `later` (later - earlier).
function daysBetween(later: string, earlier: string): number | null {
  if (!later || !earlier) return null;
  const a = new Date(later + (later.length === 10 ? "T00:00:00" : "")).getTime();
  const b = new Date(earlier + (earlier.length === 10 ? "T00:00:00" : "")).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

// Short human-friendly label for a register candidate, used inside
// candidate_vendor_names so the /payee-matching dropdown carries enough
// info to distinguish two same-amount checks at a glance.
function labelRegisterCandidate(reg: any, vendorName: string): string {
  const dateStr = reg.check_date
    ? new Date(reg.check_date + (String(reg.check_date).length === 10 ? "T00:00:00" : "")).toLocaleDateString("en-US", { month: "short", day: "numeric" })
    : "—";
  const num = reg.check_number ? `#${reg.check_number}` : "(no #)";
  return `${vendorName} — Check ${num}, written ${dateStr}`;
}

function moneyEqualCents(a: number, b: number): boolean {
  return Math.round(Math.abs(a) * 100) === Math.round(Math.abs(b) * 100);
}

// ── Name-match helpers (Phase 1b-2b) ───────────────────────────────────────
//
// normalizeForMatch is an inline copy of src/lib/payeeMatch.js. Deno can't
// cross-import from the frontend, so the two must be kept manually in sync.
// Tracked as FU-34.
function normalizeForMatch(s: unknown): string {
  if (!s) return "";
  return String(s)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Extract a payee name from common outbound-ACH/Zelle description patterns.
// Returns the raw extracted string (not normalized); caller normalizes for
// comparison. Returns null when no pattern matches — that's the correct
// "this isn't a person-payment row" signal and the row falls to unmatched.
function extractPayeeName(desc: string | null | undefined): string | null {
  if (!desc) return null;
  // WF Direct Pay-Payment- <NAME> -Tran ID <digits>
  let m = /WF Direct Pay-Payment-\s*(.+?)\s*-Tran ID\s/i.exec(desc);
  if (m) return m[1].trim();
  // ZELLE PAYMENT TO <NAME> [<digits>] | ZELLE TO <NAME> [<digits>]
  m = /ZELLE\s+(?:payment\s+to|to)\s+(.+?)(?:\s+\d|$)/i.exec(desc);
  if (m) return m[1].trim();
  return null;
}

// Conservative stopword strip — only trailing tokens, only this small set.
// "Sitiveni Sorokacika PAYROLL" → "Sitiveni Sorokacika".
const NAME_TRAILING_STOPWORDS = new Set(["payroll", "pay", "balance"]);
function stripTrailingStopwords(normalized: string): string {
  if (!normalized) return normalized;
  const parts = normalized.split(" ");
  while (parts.length > 1 && NAME_TRAILING_STOPWORDS.has(parts[parts.length - 1])) {
    parts.pop();
  }
  return parts.join(" ");
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (user && user.role !== "admin") {
      return Response.json({ error: "Forbidden: Admin access required" }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* body optional */ }
    const dryRun: boolean = !!body?.dry_run;
    const forceVendorId: string | null = body?.force_vendor_id || null;
    const forceRegisterId: string | null = body?.force_register_id || null;
    const learnAliasFromDescription: boolean = !!body?.learn_alias_from_description;
    const explicitIds: string[] | null = Array.isArray(body?.bank_transaction_ids) && body.bank_transaction_ids.length > 0
      ? body.bank_transaction_ids
      : null;

    if ((forceVendorId || forceRegisterId) && (!explicitIds || explicitIds.length !== 1)) {
      return Response.json({
        error: "force_vendor_id / force_register_id require exactly one bank_transaction_ids entry",
      }, { status: 400 });
    }

    // ── Inputs ──────────────────────────────────────────────────────────────
    const [allTransactions, vendors, allRegisterOutstanding] = await Promise.all([
      explicitIds
        ? Promise.all(explicitIds.map((id: string) =>
            base44.asServiceRole.entities.BankTransaction.filter({ id }).then((r: any[]) => r[0] || null)
          )).then(rows => rows.filter(Boolean))
        : base44.asServiceRole.entities.BankTransaction.list("-transaction_date", 5000),
      base44.asServiceRole.entities.Vendor.list("", 10000),
      base44.asServiceRole.entities.CheckRegister.filter({ status: "outstanding" }),
    ]);

    // Outbound, unmatched, not-void only (when scanning).
    const targets = (explicitIds
      ? allTransactions
      : allTransactions.filter((t: any) =>
          !t.payee_vendor_id &&
          (typeof t.amount === "number" ? t.amount < 0 : false) &&
          t.status !== "void"
        )
    );

    const activeVendors = vendors.filter((v: any) => v.is_active !== false);
    const vendorById: Record<string, any> = Object.fromEntries(activeVendors.map((v: any) => [v.id, v]));

    // ── Force-commit branch (single tx, human-picked vendor or register) ───
    // Two variants:
    //   1. force_register_id → check-path pick. Resolves vendor from the
    //      register entry, sets BT.payee_vendor_id, AND flips the register
    //      entry to cleared (two-write, with partial-failure handling).
    //      Used when the OM picks a candidate from a check needs_review row.
    //   2. force_vendor_id (no register) → ACH-path pick. Single write.
    if (forceVendorId || forceRegisterId) {
      const txn = targets[0];
      if (!txn) return Response.json({ error: "Transaction not found" }, { status: 404 });

      let reg: any = null;
      let v: any = null;

      if (forceRegisterId) {
        const regRows = await base44.asServiceRole.entities.CheckRegister.filter({ id: forceRegisterId });
        reg = regRows?.[0] || null;
        if (!reg) return Response.json({ error: "Register entry not found" }, { status: 404 });
        if (reg.status !== "outstanding") {
          return Response.json({ error: `Register entry status is ${reg.status}, expected outstanding` }, { status: 409 });
        }
        v = vendorById[reg.vendor_id] || null;
        // If the caller also passed force_vendor_id, sanity-check it matches.
        if (forceVendorId && forceVendorId !== reg.vendor_id) {
          return Response.json({ error: "force_vendor_id does not match register entry's vendor_id" }, { status: 400 });
        }
      } else {
        v = vendorById[forceVendorId!];
      }

      if (!v) return Response.json({ error: "Vendor not found or inactive" }, { status: 404 });

      const mechanism = forceRegisterId ? "check" : "manual_pick";
      const result: any = {
        transaction_id: txn.id,
        transaction_date: txn.transaction_date,
        amount: txn.amount,
        description: txn.description,
        mechanism,
        state: "confident",
        candidate_vendor_ids: [v.id],
        candidate_vendor_names: [v.display_name],
        register_entry_id: reg?.id || undefined,
        note: forceRegisterId
          ? "Human pick of register entry from /payee-matching review (numberless check)"
          : "Human pick from /payee-matching review",
      };

      if (dryRun) {
        return Response.json({
          success: true, dry_run: true, scanned: 1,
          by_state: { confident: 1, needs_review: 0, unmatched: 0 },
          results: [result], partial_failures: [],
        });
      }

      try {
        await base44.asServiceRole.entities.BankTransaction.update(txn.id, { payee_vendor_id: v.id });
      } catch (err) {
        return Response.json({ error: `BankTransaction update failed: ${(err as Error).message}` }, { status: 500 });
      }

      const committedRow: any = { transaction_id: txn.id, vendor_id: v.id, mechanism };
      const partials: any[] = [];

      if (reg) {
        try {
          await base44.asServiceRole.entities.CheckRegister.update(reg.id, {
            status: "cleared",
            matched_bank_transaction_id: txn.id,
            matched_at: new Date().toISOString(),
          });
          committedRow.register_entry_id = reg.id;
        } catch (err) {
          partials.push({ transaction_id: txn.id, register_id: reg.id, stage: "check_register_update", error: (err as Error).message });
          committedRow.register_entry_id = reg.id;
          committedRow.partial = true;
          result.note = `${result.note}. Partial: BankTransaction.payee_vendor_id set, but CheckRegister update failed: ${(err as Error).message}`;
        }
      }

      // Learning step for name-match needs_review picks: when the UI sets
      // learn_alias_from_description, append the normalized description to
      // the picked vendor's payment_aliases so the next sight of the same
      // description matches via sub-path (a) (name_alias confident).
      // Scoped to vendor picks; skipped on check picks (they have their
      // own confident key via the register entry).
      if (learnAliasFromDescription && !reg && txn.description) {
        const norm = normalizeForMatch(txn.description);
        if (norm) {
          const currentAliases: string[] = Array.isArray(v.payment_aliases) ? v.payment_aliases : [];
          const has = currentAliases.some((a: string) => normalizeForMatch(a) === norm);
          if (!has) {
            try {
              await base44.asServiceRole.entities.Vendor.update(v.id, {
                payment_aliases: [...currentAliases, norm],
              });
              result.note = `${result.note} Alias learned for future auto-match.`;
            } catch (err) {
              partials.push({ transaction_id: txn.id, vendor_id: v.id, stage: "vendor_alias_update", error: (err as Error).message });
            }
          }
        }
      }

      return Response.json({
        success: true, dry_run: false, scanned: 1,
        by_state: { confident: 1, needs_review: 0, unmatched: 0 },
        committed: [committedRow],
        results: [result],
        partial_failures: partials,
      });
    }

    // ── Main loop ──────────────────────────────────────────────────────────
    const results: any[] = [];
    const partialFailures: any[] = [];
    const committed: any[] = [];

    // Register lookup index: key = `${bank_account_id}|${normalizedCheckNumber}`
    const registerIndex: Record<string, any[]> = {};
    for (const r of allRegisterOutstanding) {
      const norm = normalizeCheckNumber(r.check_number);
      if (!norm || !r.bank_account_id) continue;
      const k = `${r.bank_account_id}|${norm}`;
      (registerIndex[k] ||= []).push(r);
    }

    // Vendor lookup by tail: tail -> [vendor]
    const vendorByTail: Record<string, any[]> = {};
    for (const v of activeVendors) {
      const tails: string[] = Array.isArray(v.ach_account_last4) ? v.ach_account_last4 : [];
      for (const t of tails) {
        const key = String(t).trim();
        if (!/^\d{4}$/.test(key)) continue;
        (vendorByTail[key] ||= []).push(v);
      }
    }

    // Vendor lookups for the name-matcher (Phase 1b-2b):
    //   aliasIndex   — normalized payment_alias  → [vendor]
    //   nameIndex    — normalized display_name   → [vendor]
    // Built once per run.
    const aliasIndex: Record<string, any[]> = {};
    const nameIndex: Record<string, any[]> = {};
    for (const v of activeVendors) {
      const dn = normalizeForMatch(v.display_name);
      if (dn) (nameIndex[dn] ||= []).push(v);
      const aliases: string[] = Array.isArray(v.payment_aliases) ? v.payment_aliases : [];
      for (const a of aliases) {
        const k = normalizeForMatch(a);
        if (k) (aliasIndex[k] ||= []).push(v);
      }
    }

    // Append a learned alias to a vendor's payment_aliases list (read-
    // modify-write; dedupes against normalized comparison). Non-fatal —
    // logged in partialFailures if it throws but the BT write that
    // preceded it stays committed.
    async function learnAlias(vendor: any, rawAlias: string, txnId: string) {
      const norm = normalizeForMatch(rawAlias);
      if (!norm) return;
      const current: string[] = Array.isArray(vendor.payment_aliases) ? vendor.payment_aliases : [];
      const has = current.some(a => normalizeForMatch(a) === norm);
      if (has) return;
      try {
        await base44.asServiceRole.entities.Vendor.update(vendor.id, {
          payment_aliases: [...current, norm],
        });
        // Update the in-memory vendor + alias index so a same-run later
        // transaction with the same description hits sub-path (a).
        vendor.payment_aliases = [...current, norm];
        (aliasIndex[norm] ||= []).push(vendor);
      } catch (err) {
        partialFailures.push({
          transaction_id: txnId,
          vendor_id: vendor.id,
          stage: "vendor_alias_update",
          error: (err as Error).message,
        });
      }
    }

    for (const t of targets) {
      const base = {
        transaction_id: t.id,
        transaction_date: t.transaction_date,
        amount: t.amount,
        description: t.description,
      };

      // Skip already-matched (defensive in explicit-ids path)
      if (t.payee_vendor_id) {
        results.push({ ...base, mechanism: null, state: "already_matched",
          candidate_vendor_ids: [t.payee_vendor_id], note: "Already has payee_vendor_id" });
        continue;
      }

      // ── 1) CHECK MATCH ───────────────────────────────────────────────────
      const checkRaw = t.check_number ?? extractCheckNumberFromDescription(t.description);
      const checkNorm = normalizeCheckNumber(checkRaw);
      if (checkNorm && t.bank_account_id) {
        const k = `${t.bank_account_id}|${checkNorm}`;
        const candidates = registerIndex[k] || [];
        if (candidates.length === 1) {
          const reg = candidates[0];
          if (moneyEqualCents(t.amount, reg.amount)) {
            const v = vendorById[reg.vendor_id] || null;
            const r: any = {
              ...base,
              mechanism: "check",
              state: "confident",
              check_number: checkNorm,
              candidate_vendor_ids: v ? [v.id] : [reg.vendor_id],
              candidate_vendor_names: v ? [v.display_name] : ["(vendor inactive or missing)"],
              register_entry_id: reg.id,
              note: null,
            };
            if (!dryRun) {
              // Two-write: BT first; if it fails, no register write.
              try {
                await base44.asServiceRole.entities.BankTransaction.update(t.id, { payee_vendor_id: reg.vendor_id });
              } catch (err) {
                r.state = "write_failed";
                r.note = `BankTransaction update failed: ${(err as Error).message}`;
                partialFailures.push({ transaction_id: t.id, register_id: reg.id, stage: "bank_transaction_update", error: (err as Error).message });
                results.push(r);
                continue;
              }
              // Now register; if THIS fails, partial state is documented.
              try {
                await base44.asServiceRole.entities.CheckRegister.update(reg.id, {
                  status: "cleared",
                  matched_bank_transaction_id: t.id,
                  matched_at: new Date().toISOString(),
                });
                committed.push({ transaction_id: t.id, vendor_id: reg.vendor_id, mechanism: "check", register_entry_id: reg.id });
              } catch (err) {
                r.note = `Partial: BankTransaction.payee_vendor_id set, but CheckRegister update failed: ${(err as Error).message}`;
                partialFailures.push({ transaction_id: t.id, register_id: reg.id, stage: "check_register_update", error: (err as Error).message });
                committed.push({ transaction_id: t.id, vendor_id: reg.vendor_id, mechanism: "check", register_entry_id: reg.id, partial: true });
              }
            }
            results.push(r);
            continue;
          } else {
            // Same check# but amount doesn't match: needs human review.
            const v = vendorById[reg.vendor_id] || null;
            results.push({
              ...base,
              mechanism: "check",
              state: "needs_review",
              check_number: checkNorm,
              candidate_vendor_ids: v ? [v.id] : [reg.vendor_id],
              candidate_vendor_names: v ? [v.display_name] : ["(vendor inactive or missing)"],
              register_entry_id: reg.id,
              note: `Check #${checkNorm} register amount $${reg.amount} ≠ transaction amount $${Math.abs(t.amount)}`,
            });
            continue;
          }
        } else if (candidates.length > 1) {
          results.push({
            ...base,
            mechanism: "check",
            state: "needs_review",
            check_number: checkNorm,
            candidate_vendor_ids: candidates.map((c: any) => c.vendor_id),
            candidate_vendor_names: candidates.map((c: any) =>
              labelRegisterCandidate(c, vendorById[c.vendor_id]?.display_name || "(vendor inactive or missing)")
            ),
            candidate_register_ids: candidates.map((c: any) => c.id),
            note: `Check #${checkNorm} matches ${candidates.length} outstanding register entries on this account.`,
          });
          continue;
        }
        // candidates.length === 0 → fall through to Path B (numberless),
        // then ACH tail attempt.
      }

      // ── 1B) NUMBERLESS CHECK MATCH (amount + bank_account + date window) ─
      // Wells Fargo bank rows for checks are literally "CHECK" /
      // "CASHED CHECK" / "DEPOSITED OR CASHED CHECK" with no check number
      // anywhere in the description and no check_number on the row.
      // Match outstanding CheckRegister entries by (bank_account_id +
      // exact amount + check_date within CHECK_DATE_WINDOW_DAYS before
      // the bank transaction_date). Directional: check_date <= txn_date.
      const isBareCheckRow = !checkNorm && t.bank_account_id && /\bCHECK\b/i.test(t.description || "");
      if (isBareCheckRow) {
        const numberlessCandidates = allRegisterOutstanding.filter((reg: any) => {
          if (reg.bank_account_id !== t.bank_account_id) return false;
          if (!moneyEqualCents(t.amount, reg.amount)) return false;
          const delta = daysBetween(t.transaction_date, reg.check_date);
          if (delta === null) return false;
          return delta >= 0 && delta <= CHECK_DATE_WINDOW_DAYS;
        });

        if (numberlessCandidates.length === 1) {
          const reg = numberlessCandidates[0];
          const v = vendorById[reg.vendor_id] || null;
          const r: any = {
            ...base,
            mechanism: "check",
            state: "confident",
            check_number: reg.check_number || null,
            candidate_vendor_ids: v ? [v.id] : [reg.vendor_id],
            candidate_vendor_names: v ? [v.display_name] : ["(vendor inactive or missing)"],
            register_entry_id: reg.id,
            note: "Matched by amount + date (no check # on bank row).",
          };
          if (!dryRun) {
            // Two-write: BT first; if it fails, no register write.
            try {
              await base44.asServiceRole.entities.BankTransaction.update(t.id, { payee_vendor_id: reg.vendor_id });
            } catch (err) {
              r.state = "write_failed";
              r.note = `BankTransaction update failed: ${(err as Error).message}`;
              partialFailures.push({ transaction_id: t.id, register_id: reg.id, stage: "bank_transaction_update", error: (err as Error).message });
              results.push(r);
              continue;
            }
            try {
              await base44.asServiceRole.entities.CheckRegister.update(reg.id, {
                status: "cleared",
                matched_bank_transaction_id: t.id,
                matched_at: new Date().toISOString(),
              });
              committed.push({ transaction_id: t.id, vendor_id: reg.vendor_id, mechanism: "check", register_entry_id: reg.id });
            } catch (err) {
              r.note = `Matched by amount + date. Partial: BankTransaction.payee_vendor_id set, but CheckRegister update failed: ${(err as Error).message}`;
              partialFailures.push({ transaction_id: t.id, register_id: reg.id, stage: "check_register_update", error: (err as Error).message });
              committed.push({ transaction_id: t.id, vendor_id: reg.vendor_id, mechanism: "check", register_entry_id: reg.id, partial: true });
            }
          }
          results.push(r);
          continue;
        }
        if (numberlessCandidates.length >= 2) {
          // Expected to be common — round amounts ($160/$480/$320/etc) recur.
          // Candidate labels carry check_number + check_date so the OM can
          // distinguish them in the /payee-matching dropdown.
          results.push({
            ...base,
            mechanism: "check",
            state: "needs_review",
            candidate_vendor_ids: numberlessCandidates.map((reg: any) => reg.vendor_id),
            candidate_vendor_names: numberlessCandidates.map((reg: any) =>
              labelRegisterCandidate(reg, vendorById[reg.vendor_id]?.display_name || "(vendor inactive or missing)")
            ),
            candidate_register_ids: numberlessCandidates.map((reg: any) => reg.id),
            note: `Bank row has no check # — ${numberlessCandidates.length} outstanding register entries match by amount + date window (within ${CHECK_DATE_WINDOW_DAYS} days before this transaction). Pick the right one.`,
          });
          continue;
        }
        // numberlessCandidates.length === 0 → fall through to ACH attempt.
      }

      // ── 2) ACH-TAIL MATCH ────────────────────────────────────────────────
      const tail = extractAchTail(t.description);
      if (tail) {
        const matches = vendorByTail[tail] || [];
        if (matches.length === 1) {
          const v = matches[0];
          const r: any = {
            ...base,
            mechanism: "ach_tail",
            state: "confident",
            extracted_tail: tail,
            candidate_vendor_ids: [v.id],
            candidate_vendor_names: [v.display_name],
            note: null,
          };
          if (!dryRun) {
            try {
              await base44.asServiceRole.entities.BankTransaction.update(t.id, { payee_vendor_id: v.id });
              committed.push({ transaction_id: t.id, vendor_id: v.id, mechanism: "ach_tail" });
            } catch (err) {
              r.state = "write_failed";
              r.note = `BankTransaction update failed: ${(err as Error).message}`;
              partialFailures.push({ transaction_id: t.id, stage: "bank_transaction_update", error: (err as Error).message });
            }
          }
          results.push(r);
          continue;
        }
        if (matches.length >= 2) {
          results.push({
            ...base,
            mechanism: "ach_tail",
            state: "needs_review",
            extracted_tail: tail,
            candidate_vendor_ids: matches.map((v: any) => v.id),
            candidate_vendor_names: matches.map((v: any) => v.display_name),
            note: `Tail ${tail} matches ${matches.length} vendors; pick one.`,
          });
          continue;
        }
        results.push({
          ...base,
          mechanism: "ach_tail",
          state: "unmatched",
          extracted_tail: tail,
          note: `Tail ${tail} not on any Vendor's ach_account_last4 list.`,
        });
        continue;
      }

      // ── 3) NAME MATCH (alias / exact / fuzzy) ────────────────────────────
      // Three sub-paths in priority order; first one that resolves wins.
      const normDesc = normalizeForMatch(t.description);

      // (a) Learned alias — instant confident on prior-seen description.
      if (normDesc) {
        const aliasHits = aliasIndex[normDesc] || [];
        if (aliasHits.length === 1) {
          const v = aliasHits[0];
          const r: any = {
            ...base,
            mechanism: "name_alias",
            state: "confident",
            matched_alias: normDesc,
            candidate_vendor_ids: [v.id],
            candidate_vendor_names: [v.display_name],
            note: "Matched against a learned payment_alias.",
          };
          if (!dryRun) {
            try {
              await base44.asServiceRole.entities.BankTransaction.update(t.id, { payee_vendor_id: v.id });
              committed.push({ transaction_id: t.id, vendor_id: v.id, mechanism: "name_alias" });
            } catch (err) {
              r.state = "write_failed";
              r.note = `BankTransaction update failed: ${(err as Error).message}`;
              partialFailures.push({ transaction_id: t.id, stage: "bank_transaction_update", error: (err as Error).message });
            }
          }
          results.push(r);
          continue;
        }
        if (aliasHits.length >= 2) {
          results.push({
            ...base,
            mechanism: "name_alias",
            state: "needs_review",
            matched_alias: normDesc,
            candidate_vendor_ids: aliasHits.map((v: any) => v.id),
            candidate_vendor_names: aliasHits.map((v: any) => v.display_name),
            note: `${aliasHits.length} vendors share this alias; pick one.`,
          });
          continue;
        }
      }

      // (b)/(c) require an extracted name from a known pattern.
      const extractedRaw = extractPayeeName(t.description);
      if (!extractedRaw) {
        // No alias hit and no extractor pattern matches → not a person-pay
        // row (card / utility / rent / merchant). Fall through to unmatched.
        results.push({
          ...base,
          mechanism: null,
          state: "unmatched",
          note: "No alias hit and no payee-name extractor pattern matched.",
        });
        continue;
      }
      const extractedNorm = normalizeForMatch(extractedRaw);

      // (b) Exact match on normalized Vendor.display_name.
      let nameHits = extractedNorm ? (nameIndex[extractedNorm] || []) : [];
      if (nameHits.length === 1) {
        const v = nameHits[0];
        const r: any = {
          ...base,
          mechanism: "name_exact",
          state: "confident",
          extracted_name: extractedRaw,
          candidate_vendor_ids: [v.id],
          candidate_vendor_names: [v.display_name],
          note: "Extracted name exactly matched Vendor.display_name.",
        };
        if (!dryRun) {
          try {
            await base44.asServiceRole.entities.BankTransaction.update(t.id, { payee_vendor_id: v.id });
            committed.push({ transaction_id: t.id, vendor_id: v.id, mechanism: "name_exact" });
            // Learning step: record the full normalized description so
            // sub-path (a) catches identical descriptions next run.
            await learnAlias(v, t.description, t.id);
          } catch (err) {
            r.state = "write_failed";
            r.note = `BankTransaction update failed: ${(err as Error).message}`;
            partialFailures.push({ transaction_id: t.id, stage: "bank_transaction_update", error: (err as Error).message });
          }
        }
        results.push(r);
        continue;
      }
      // 2+ exact matches: fall through to fuzzy, which will narrow or
      // surface them all as needs_review.

      // (c) Fuzzy / partial — try stopword strip first, then substring both ways.
      const stripped = stripTrailingStopwords(extractedNorm);
      let fuzzyHits: any[] = [];
      let fuzzyNote = "";
      if (stripped && stripped !== extractedNorm && nameIndex[stripped]) {
        fuzzyHits = nameIndex[stripped];
        fuzzyNote = `Stopword stripped from extracted name; matched on "${stripped}".`;
      }
      if (fuzzyHits.length === 0 && extractedNorm) {
        const subHits = activeVendors.filter((v: any) => {
          const dn = normalizeForMatch(v.display_name);
          if (!dn) return false;
          return extractedNorm.includes(dn) || dn.includes(extractedNorm);
        });
        if (subHits.length > 0) {
          fuzzyHits = subHits;
          fuzzyNote = `Substring match between extracted name and Vendor.display_name (both directions).`;
        }
      }
      if (fuzzyHits.length === 0 && nameHits.length >= 2) {
        // Re-surface the 2+ exact matches from (b) so the human can pick.
        fuzzyHits = nameHits;
        fuzzyNote = `Extracted name "${extractedRaw}" matched ${nameHits.length} Vendor display_names exactly; pick one.`;
      }

      if (fuzzyHits.length >= 1) {
        // Per spec: fuzzy always needs_review, even when exactly 1, so
        // the human confirms and the alias is learned cleanly.
        results.push({
          ...base,
          mechanism: fuzzyHits.length === 1 ? "name_fuzzy" : "name_fuzzy",
          state: "needs_review",
          extracted_name: extractedRaw,
          candidate_vendor_ids: fuzzyHits.map((v: any) => v.id),
          candidate_vendor_names: fuzzyHits.map((v: any) => v.display_name),
          note: fuzzyNote || `Fuzzy match on extracted name "${extractedRaw}".`,
        });
        continue;
      }

      // No alias, no exact, no fuzzy → unmatched (but we did extract a name).
      results.push({
        ...base,
        mechanism: null,
        state: "unmatched",
        extracted_name: extractedRaw,
        note: `Extracted name "${extractedRaw}" did not match any active Vendor.display_name (exact, stopword-stripped, or substring).`,
      });
      continue;
    }

    const tally = { confident: 0, needs_review: 0, unmatched: 0, write_failed: 0, already_matched: 0 };
    for (const r of results) {
      if (tally[r.state as keyof typeof tally] !== undefined) (tally as any)[r.state]++;
    }

    return Response.json({
      success: true,
      dry_run: dryRun,
      scanned: targets.length,
      by_state: tally,
      results,
      committed: dryRun ? [] : committed,
      partial_failures: partialFailures,
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
});
