/**
 * qbMigrationImport
 * Executes the multi-phase QuickBooks migration import.
 * Payload: { tabs, batch_id, filename, is_pilot }
 * Returns: { success, batch_id, summary, errors }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function parseDateFlexible(val) {
  if (!val || !String(val).trim()) return null;
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parts = s.split("/");
  if (parts.length === 3) {
    const [m, d, y] = parts;
    if (y.length === 4) return `${y}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
  }
  const dt = new Date(s);
  if (!isNaN(dt.getTime())) return dt.toISOString().slice(0,10);
  return null;
}

function normalizeName(first, last) {
  return `${first.trim().toLowerCase()}|${last.trim().toLowerCase()}`;
}

function toBool(val) {
  if (typeof val === "boolean") return val;
  if (!val) return false;
  return ["true","yes","1"].includes(String(val).trim().toLowerCase());
}

function toNum(val) {
  const n = parseFloat(String(val).replace(/[,$]/g,""));
  return isNaN(n) ? 0 : n;
}

async function fetchAll(entity, pageSize = 200) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await entity.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
  }
  return results;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const allowed = ["admin", "owner", "accounting_admin"];
    const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: user.email }).catch(() => []);
    const fr = assignments?.[0]?.assigned_role || null;
    if (!allowed.includes(user.role) && !["accounting_manager", "app_manager", "executive_director"].includes(fr)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const { tabs, batch_id, filename, is_pilot } = await req.json();

    // Load all infrastructure up front
    const [facilities, llcs, existingResidents, existingBillingProfiles, payerAliases, existingInvoices, existingPayments] = await Promise.all([
      fetchAll(base44.asServiceRole.entities.Facility),
      fetchAll(base44.asServiceRole.entities.LLC),
      fetchAll(base44.asServiceRole.entities.Resident),
      fetchAll(base44.asServiceRole.entities.BillingProfile),
      fetchAll(base44.asServiceRole.entities.PayerAlias),
      fetchAll(base44.asServiceRole.entities.AccountingInvoice),
      fetchAll(base44.asServiceRole.entities.AccountingPayment),
    ]);

    // Build lookup maps
    const facilityByName = {};
    facilities.forEach(f => { facilityByName[f.name?.trim().toLowerCase()] = f; });

    const llcByName = {};
    llcs.forEach(l => { llcByName[l.name?.trim().toLowerCase()] = l; });

    const payerByCanonical = {};
    const payerByAlias = {};
    payerAliases.forEach(p => {
      if (p.canonical) payerByCanonical[p.canonical.trim().toLowerCase()] = p;
      if (p.alias) payerByAlias[p.alias.trim().toLowerCase()] = p;
    });

    const residentByMatchKey = {};
    existingResidents.forEach(r => {
      if (r.resident_match_key) residentByMatchKey[r.resident_match_key] = r;
    });

    const bpByKey = {}; // key: resident_id||qb_customer_id||llc_id
    existingBillingProfiles.forEach(bp => {
      const k = `${bp.resident_id}||${bp.qb_customer_id || ""}||${bp.llc_id || ""}`;
      bpByKey[k] = bp;
    });

    const invoiceByQbId = {};
    existingInvoices.forEach(inv => {
      if (inv.qb_invoice_id) invoiceByQbId[inv.qb_invoice_id] = inv;
    });

    const paymentByQbId = {};
    existingPayments.forEach(p => {
      if (p.qb_payment_id) paymentByQbId[p.qb_payment_id] = p;
    });

    // Summary counters
    const summary = {
      residents_created: 0, residents_merged: 0, residents_skipped: 0,
      billing_profiles_created: 0, billing_profiles_merged: 0, billing_profiles_skipped: 0,
      invoices_created: 0, invoices_updated: 0, invoices_skipped: 0,
      payments_created: 0, payments_skipped: 0,
      notes_created: 0,
      follow_ups_created: 0,
      audit_log_entries: 0,
      total_errors: 0,
    };
    const importErrors = [];

    // In-memory maps built during import
    const personKeyToResidentId = {};   // person_key -> resident.id
    const bpKeyToProfileId = {};        // person_key||qb_customer_id||llc_id -> bp.id
    const invoiceNumberToId = {};       // invoice_number -> invoice.id (within this batch)

    // ── Phase A: Residents ────────────────────────────────────────────────────
    const residentRows = tabs.Residents || [];
    for (let i = 0; i < residentRows.length; i++) {
      const row = residentRows[i];
      try {
        if (!row.person_key || !row.first_name || !row.last_name) {
          importErrors.push({ phase: "Residents", row: i+2, message: "Missing person_key/first_name/last_name" });
          summary.total_errors++;
          continue;
        }
        const dobIso = parseDateFlexible(row.dob) || "";
        const nameKey = `${normalizeName(row.first_name, row.last_name)}|${dobIso}`;
        let resident = residentByMatchKey[nameKey];

        const facilityId = row.assigned_facility_name
          ? (facilityByName[row.assigned_facility_name.trim().toLowerCase()]?.id || null)
          : null;

        const llcObj = row.llc_id ? llcByName[row.llc_id.trim().toLowerCase()] : null;

        const residentData = {
          first_name: row.first_name.trim(),
          last_name: row.last_name.trim(),
          date_of_birth: dobIso || undefined,
          resident_match_key: nameKey,
          status: row.status?.trim() || "placed",
          gender: row.gender?.trim() || undefined,
          move_in_date: parseDateFlexible(row.move_in_date) || undefined,
          assigned_facility_id: facilityId || undefined,
          llc_id: llcObj?.id || undefined,
          medi_cal_cin: row.medi_cal_cin?.trim() || undefined,
          primary_diagnosis: row.primary_diagnosis?.trim() || undefined,
          health_summary: row.health_summary?.trim() || undefined,
          responsible_party_name: row.responsible_party_name?.trim() || undefined,
          responsible_party_phone: row.responsible_party_phone?.trim() || undefined,
          responsible_party_email: row.responsible_party_email?.trim() || undefined,
          import_batch_id: batch_id,
          import_source: "qb_migration",
          is_soft_deleted: false,
        };

        if (!resident) {
          resident = await base44.asServiceRole.entities.Resident.create(residentData);
          residentByMatchKey[nameKey] = resident;
          summary.residents_created++;
        } else {
          // Merge — update non-destructively
          await base44.asServiceRole.entities.Resident.update(resident.id, {
            import_batch_id: batch_id,
            import_source: "qb_migration",
          });
          summary.residents_merged++;
        }

        personKeyToResidentId[row.person_key] = resident.id;
      } catch (err) {
        importErrors.push({ phase: "Residents", row: i+2, message: err.message });
        summary.total_errors++;
      }
    }

    // ── Phase B: Billing Profiles ─────────────────────────────────────────────
    const bpRows = tabs.Billing_Profiles || [];
    for (let i = 0; i < bpRows.length; i++) {
      const row = bpRows[i];
      try {
        const residentId = personKeyToResidentId[row.person_key];
        if (!residentId) {
          importErrors.push({ phase: "Billing_Profiles", row: i+2, message: `person_key "${row.person_key}" not resolved` });
          summary.billing_profiles_skipped++;
          continue;
        }

        const llcObj = row.llc_id ? llcByName[row.llc_id.trim().toLowerCase()] : null;
        const llcEntityId = llcObj?.id || null;

        // Resolve payer alias
        const pc = row.payer_canonical?.trim().toLowerCase() || "";
        let payerAlias = payerByCanonical[pc] || payerByAlias[pc] || null;
        if (!payerAlias && pc) {
          // Create pending alias
          payerAlias = await base44.asServiceRole.entities.PayerAlias.create({
            alias: row.payer_display || row.payer_canonical,
            canonical: pc.replace(/\s+/g, "_"),
            active: false,
            notes: "Auto-created during QB migration — review and activate",
          });
          payerByCanonical[pc] = payerAlias;
        }

        const bpLookupKey = `${residentId}||${row.qb_customer_id || ""}||${llcEntityId || ""}`;
        let bp = bpByKey[bpLookupKey];

        const bpData = {
          resident_id: residentId,
          qb_customer_id: row.qb_customer_id?.trim() || undefined,
          llc_id: llcEntityId || undefined,
          payer_name: row.payer_display?.trim() || row.payer_canonical?.trim() || "",
          payer_alias_id: payerAlias?.id || undefined,
          billing_type: row.billing_type?.trim() || undefined,
          rate_type: row.rate_type?.trim() || undefined,
          rate_amount: row.rate_amount ? toNum(row.rate_amount) : undefined,
          billing_active: toBool(row.billing_active ?? true),
          start_date: parseDateFlexible(row.start_date) || undefined,
          end_date: parseDateFlexible(row.end_date) || undefined,
          status: "active",
          billing_contact_name: row.billing_contact_name?.trim() || undefined,
          billing_contact_email: row.billing_contact_email?.trim() || undefined,
          billing_contact_phone: row.billing_contact_phone?.trim() || undefined,
          notes: row.notes?.trim() || undefined,
          import_batch_id: batch_id,
          import_source: "qb_migration",
          is_imported: true,
        };

        if (!bp) {
          bp = await base44.asServiceRole.entities.BillingProfile.create(bpData);
          bpByKey[bpLookupKey] = bp;
          summary.billing_profiles_created++;
        } else {
          await base44.asServiceRole.entities.BillingProfile.update(bp.id, {
            import_batch_id: batch_id,
            import_source: "qb_migration",
          });
          summary.billing_profiles_merged++;
        }

        const bpMapKey = `${row.person_key}||${row.qb_customer_id}||${row.llc_id}`;
        bpKeyToProfileId[bpMapKey] = bp.id;
      } catch (err) {
        importErrors.push({ phase: "Billing_Profiles", row: i+2, message: err.message });
        summary.total_errors++;
      }
    }

    // ── Phase C: Invoices ─────────────────────────────────────────────────────
    const invoiceRows = tabs.Invoices || [];
    for (let i = 0; i < invoiceRows.length; i++) {
      const row = invoiceRows[i];
      try {
        const residentId = personKeyToResidentId[row.person_key];
        const bpMapKey = `${row.person_key}||${row.qb_customer_id}||${row.llc_id}`;
        const billingProfileId = bpKeyToProfileId[bpMapKey];
        const llcObj = row.llc_id ? llcByName[row.llc_id.trim().toLowerCase()] : null;

        const total = toNum(row.amount);
        const balance = row.balance !== undefined ? toNum(row.balance) : total;

        let status = row.status?.trim().toLowerCase() || "";
        if (!status) status = balance <= 0 ? "paid" : "open";
        const validStatuses = ["paid","open","overdue","void","credit_memo","write_off"];
        if (!validStatuses.includes(status)) status = "open";

        const invoiceData = {
          resident_id: residentId || undefined,
          billing_profile_id: billingProfileId || undefined,
          llc_id: llcObj?.id || undefined,
          number: row.invoice_number?.trim() || undefined,
          date: parseDateFlexible(row.invoice_date) || undefined,
          due_date: parseDateFlexible(row.due_date) || undefined,
          period_start: parseDateFlexible(row.period_start) || undefined,
          period_end: parseDateFlexible(row.period_end) || undefined,
          total,
          balance,
          amount_paid: toNum(row.amount_paid),
          status,
          notes: row.notes?.trim() || undefined,
          qb_invoice_id: row.qb_invoice_id?.trim() || undefined,
          is_imported: true,
          import_batch_id: batch_id,
          import_source: "qb_migration",
        };

        const existingByQbId = row.qb_invoice_id ? invoiceByQbId[row.qb_invoice_id.trim()] : null;
        if (existingByQbId) {
          await base44.asServiceRole.entities.AccountingInvoice.update(existingByQbId.id, invoiceData);
          invoiceNumberToId[row.invoice_number] = existingByQbId.id;
          summary.invoices_updated++;
        } else {
          const inv = await base44.asServiceRole.entities.AccountingInvoice.create(invoiceData);
          invoiceNumberToId[row.invoice_number] = inv.id;
          if (row.qb_invoice_id) invoiceByQbId[row.qb_invoice_id.trim()] = inv;
          summary.invoices_created++;
        }
      } catch (err) {
        importErrors.push({ phase: "Invoices", row: i+2, message: err.message });
        summary.total_errors++;
      }
    }

    // ── Phase D: Payments ─────────────────────────────────────────────────────
    const paymentRows = tabs.Payments || [];
    for (let i = 0; i < paymentRows.length; i++) {
      const row = paymentRows[i];
      try {
        const residentId = personKeyToResidentId[row.person_key];
        const bpMapKey = `${row.person_key}||${row.qb_customer_id}||${row.llc_id}`;
        const billingProfileId = bpKeyToProfileId[bpMapKey];
        const llcObj = row.llc_id ? llcByName[row.llc_id.trim().toLowerCase()] : null;

        // Link to invoice if present
        const linkedInvoiceId = row.applied_to_invoice_number
          ? (invoiceNumberToId[row.applied_to_invoice_number.trim()] || null)
          : null;

        const existingByQbId = row.qb_payment_id ? paymentByQbId[row.qb_payment_id.trim()] : null;
        if (existingByQbId) {
          summary.payments_skipped++;
          continue;
        }

        const method = ["check","ach","wire","credit_card","cash","other"].includes(row.method?.trim().toLowerCase())
          ? row.method.trim().toLowerCase()
          : "other";

        const paymentData = {
          resident_id: residentId || undefined,
          llc_id: llcObj?.id || undefined,
          invoice_id: linkedInvoiceId || undefined,
          amount: toNum(row.amount),
          payment_date: parseDateFlexible(row.payment_date) || new Date().toISOString().slice(0,10),
          method,
          reference_number: row.reference_number?.trim() || undefined,
          notes: row.notes?.trim() || undefined,
          status: "completed",
          qb_payment_id: row.qb_payment_id?.trim() || undefined,
          import_batch_id: batch_id,
          import_source: "qb_migration",
        };

        const p = await base44.asServiceRole.entities.AccountingPayment.create(paymentData);
        if (row.qb_payment_id) paymentByQbId[row.qb_payment_id.trim()] = p;
        summary.payments_created++;
      } catch (err) {
        importErrors.push({ phase: "Payments", row: i+2, message: err.message });
        summary.total_errors++;
      }
    }

    // ── Phase E: Notes ────────────────────────────────────────────────────────
    const noteRows = tabs.Notes || [];
    for (let i = 0; i < noteRows.length; i++) {
      const row = noteRows[i];
      try {
        const residentId = personKeyToResidentId[row.person_key];
        if (!residentId) {
          importErrors.push({ phase: "Notes", row: i+2, message: `person_key "${row.person_key}" not resolved` });
          summary.total_errors++;
          continue;
        }
        const bpMapKey = `${row.person_key}||${row.qb_customer_id}||${row.llc_id}`;
        const billingProfileId = bpKeyToProfileId[bpMapKey];

        await base44.asServiceRole.entities.ResidentNote.create({
          resident_id: residentId,
          billing_profile_id: billingProfileId || undefined,
          qb_customer_id: row.qb_customer_id?.trim() || undefined,
          note_text: row.note_text_verbatim,
          note_date: parseDateFlexible(row.note_date) || undefined,
          source: "qb_migration",
          import_batch_id: batch_id,
          is_soft_deleted: false,
        });
        summary.notes_created++;
      } catch (err) {
        importErrors.push({ phase: "Notes", row: i+2, message: err.message });
        summary.total_errors++;
      }
    }

    // ── Phase F: Unmatched_Vacancy_Tracker ────────────────────────────────────
    const vacancyRows = tabs.Unmatched_Vacancy_Tracker || [];
    for (const row of vacancyRows) {
      try {
        await base44.asServiceRole.entities.MigrationFollowUp.create({
          import_batch_id: batch_id,
          category: "vacancy_tracker_no_qb_record",
          subject_name: row.resident_name || row.subject_name || "",
          facility_name: row.facility_name || "",
          home_number: row.home_number || "",
          issue: row.issue || "",
          suggested_action: row.suggested_action || "",
          raw_data: row,
          status: "open",
        });
        summary.follow_ups_created++;
      } catch { /* best-effort */ }
    }

    // ── Phase G: Fuzzy_Duplicates ─────────────────────────────────────────────
    const fuzzyRows = tabs.Fuzzy_Duplicates || [];
    for (const row of fuzzyRows) {
      try {
        await base44.asServiceRole.entities.MigrationFollowUp.create({
          import_batch_id: batch_id,
          category: "fuzzy_duplicate_review",
          subject_name: row.name_a || row.person_key_a || "",
          issue: `Possible duplicate: ${row.name_a || ""} / ${row.name_b || ""}`,
          suggested_action: row.suggested_action || "Review and merge if same person",
          raw_data: row,
          status: "open",
        });
        summary.follow_ups_created++;
      } catch { /* best-effort */ }
    }

    // ── Phase H: Audit_Log ────────────────────────────────────────────────────
    const auditRows = tabs.Audit_Log || [];
    for (const row of auditRows) {
      try {
        await base44.asServiceRole.entities.MigrationAuditLog.create({
          import_batch_id: batch_id,
          action: row.action || "audit_log_entry",
          person_key: row.person_key || undefined,
          qb_customer_id: row.qb_customer_id || undefined,
          details: row.details || row.description || JSON.stringify(row),
          raw_data: row,
          actor_email: user.email,
          is_rollback: false,
        });
        summary.audit_log_entries++;
      } catch { /* best-effort */ }
    }

    // ── Record batch ─────────────────────────────────────────────────────────
    await base44.asServiceRole.entities.QbMigrationBatch.create({
      batch_id,
      status: summary.total_errors === 0 ? "completed" : "completed",
      filename: filename || "unknown.xlsx",
      started_by: user.email,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      is_pilot: !!is_pilot,
      summary,
      validation_errors: importErrors,
    });

    return Response.json({ success: true, batch_id, summary, errors: importErrors });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});