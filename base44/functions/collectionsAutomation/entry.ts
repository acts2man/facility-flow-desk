import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { differenceInDays, parseISO, format } from 'npm:date-fns@3.6.0';

// Helper: compute corrected due date from invoice.date + payer terms + grace
// Uses invoice.date (actual generation date set by billing functions) NOT invoice.due_date
function computeCorrectedDueDate(invoice, aliasMap) {
  if (!invoice.date) return null;
  const alias = aliasMap[invoice.payer_alias_id];
  let termsDays = 30;
  let graceDays = 5;
  if (alias?.canonical?.toLowerCase().includes("recuperative")) {
    termsDays = 45;
  } else if (alias?.payment_terms_days) {
    termsDays = alias.payment_terms_days;
  }
  if (alias?.grace_period_days) graceDays = alias.grace_period_days;
  const [y, m, d] = invoice.date.split('-').map(Number);
  const dueDate = new Date(y, m - 1, d + termsDays + graceDays);
  return dueDate;
}

// Helper: determine aging bucket from corrected due date
function getAgingBucket(invoice, aliasMap, asOfDate) {
  const dueDate = computeCorrectedDueDate(invoice, aliasMap);
  if (!dueDate) return null;
  const days = differenceInDays(asOfDate, dueDate);
  if (days < 0) return "current";
  if (days <= 30) return "0-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  if (days <= 120) return "91-120";
  return "120+";
}

// Helper: set initial priority based on balance and aging
function getInitialPriority(balance, agingBucket) {
  if (!agingBucket || agingBucket === "current") return "low";
  if (agingBucket === "0-30") return balance > 5000 ? "high" : "medium";
  if (agingBucket === "31-60") return "high";
  return "critical"; // 61+ days
}

// Helper: evaluate escalation (only if case already exists)
function evaluateEscalation(caseRecord, lastAttemptDate, balance, agingBucket) {
  const daysSinceAttempt = lastAttemptDate ? differenceInDays(new Date(), parseISO(lastAttemptDate)) : null;
  const currentPriority = caseRecord.priority || "medium";

  // Escalate to high if no contact in 7+ days and balance > 3000
  if (daysSinceAttempt !== null && daysSinceAttempt >= 7 && balance > 3000 && currentPriority !== "high" && currentPriority !== "critical") {
    return "high";
  }

  // Escalate to critical if no contact in 14+ days OR in 120+ bucket
  if ((daysSinceAttempt !== null && daysSinceAttempt >= 14) || agingBucket === "120+") {
    if (currentPriority !== "critical") return "critical";
  }

  return null; // No escalation needed
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    // Admin-only function
    if (!user || user.role !== "admin") {
      return Response.json({ error: "Forbidden: Admin access required" }, { status: 403 });
    }

    const asOfDate = new Date();
    const results = {
      casesCreated: 0,
      casesEscalated: 0,
      ptpsMonitored: 0,
      errors: [],
    };

    // ─── Step 1: Fetch all invoices and existing collection cases ───
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.list("-due_date", 1000);
    const collectionCases = await base44.asServiceRole.entities.CollectionCase.list("-created_date", 500);
    const efforts = await base44.asServiceRole.entities.CollectionEffort.list("-contact_date", 1000);
    const ptps = await base44.asServiceRole.entities.PromiseToPay.list("-created_date", 500);
    const residents = await base44.asServiceRole.entities.Resident.list();

    // Build lookup maps
    const caseByResident = {};
    for (const c of collectionCases) {
      if (!caseByResident[c.resident_id] || c.created_date > caseByResident[c.resident_id].created_date) {
        caseByResident[c.resident_id] = c;
      }
    }

    const ptpByCase = {};
    for (const p of ptps) {
      if (!ptpByCase[p.collection_case_id] || p.created_date > ptpByCase[p.collection_case_id].created_date) {
        ptpByCase[p.collection_case_id] = p;
      }
    }

    const effortsByCase = {};
    for (const e of efforts) {
      if (!effortsByCase[e.collection_case_id]) effortsByCase[e.collection_case_id] = [];
      effortsByCase[e.collection_case_id].push(e);
    }

    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

    // Pre-load payer aliases once (not per-invoice)
    const payerAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const aliasMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));

    // ─── Step 2: Auto-create cases for overdue invoices without cases ───
    for (const inv of invoices) {
      // Skip if already has a case
      if (caseByResident[inv.resident_id]) continue;

      // Skip if not overdue or balance is 0
      if (inv.status === "paid" || inv.status === "void" || inv.invoice_type === "credit_memo" || (inv.balance || 0) <= 0) continue;

      const agingBucket = getAgingBucket(inv, aliasMap, asOfDate);
      if (!agingBucket || agingBucket === "current") continue; // Not overdue yet

      const resident = residentMap[inv.resident_id];
      if (!resident) continue;

      try {
        const payerName = inv.payer_alias_id ? (aliasMap[inv.payer_alias_id]?.alias || "Unknown Payer") : "Unknown Payer";

        const priority = getInitialPriority(inv.balance || 0, agingBucket);

        // Auto-create collection case
        const newCase = {
          llc_id: inv.llc_id,
          facility_id: inv.facility_id,
          resident_id: inv.resident_id,
          payer_alias_id: inv.payer_alias_id,
          payer_name: payerName,
          invoice_id: inv.id,
          status: "active",
          priority,
          aging_bucket: agingBucket,
          balance_due: inv.balance || 0,
          amount_owed: inv.balance || 0,
          invoice_due_date: inv.due_date,
          notes: `Auto-created by collections automation on ${format(new Date(), "yyyy-MM-dd HH:mm")}. Invoice ${inv.number} overdue in ${agingBucket} bucket.`,
        };

        await base44.asServiceRole.entities.CollectionCase.create(newCase);
        results.casesCreated += 1;
        caseByResident[inv.resident_id] = newCase; // Update map
      } catch (e) {
        results.errors.push(`Failed to create case for resident ${inv.resident_id}: ${e.message}`);
      }
    }

    // ─── Step 3: Evaluate escalation for existing cases ───
    for (const c of collectionCases) {
      if (c.status === "closed") continue; // Skip closed cases

      // Get last attempt date
      const caseEfforts = effortsByCase[c.id] || [];
      const lastAttempt = caseEfforts.length > 0 ? caseEfforts[caseEfforts.length - 1].contact_date : c.last_attempt_date;

      // Re-evaluate aging for current balance
      const agingBucket = c.aging_bucket; // Already stored, but could recalc from invoice_due_date if needed
      const newPriority = evaluateEscalation(c, lastAttempt, c.balance_due, agingBucket);

      if (newPriority) {
        try {
          await base44.asServiceRole.entities.CollectionCase.update(c.id, { priority: newPriority });
          results.casesEscalated += 1;
        } catch (e) {
          results.errors.push(`Failed to escalate case ${c.id}: ${e.message}`);
        }
      }
    }

    // ─── Step 4: Monitor Promise-to-Pay (PTP) status ───
    for (const ptp of ptps) {
      if (ptp.status !== "pending") continue; // Only monitor pending PTPs

      // Get associated case — fall back to resident-level lookup if no case_id stored
      const cc = ptp.collection_case_id
        ? collectionCases.find(c => c.id === ptp.collection_case_id)
        : collectionCases.find(c => c.resident_id === ptp.resident_id && c.status !== "closed");
      if (!cc) continue;

      const paymentsMade = await base44.asServiceRole.entities.AccountingPayment.filter({
        resident_id: cc.resident_id,
        payer_alias_id: cc.payer_alias_id,
        status: "completed",
      });

      // Check if promised amount was paid by promise date (cumulative, not per-payment)
      const promiseDateParsed = parseISO(ptp.promise_date);
      const promisedAmount = ptp.amount || ptp.promised_amount || 0;
      const paymentsOnTime = paymentsMade.filter(p =>
        parseISO(p.payment_date) <= promiseDateParsed
      );
      const totalPaidOnTime = paymentsOnTime.reduce((s, p) => s + (p.amount || 0), 0);

      // Only mark kept if actual payments exist AND cumulative total >= promised amount
      if (totalPaidOnTime > 0 && totalPaidOnTime >= promisedAmount) {
        // PTP was kept
        try {
          await base44.asServiceRole.entities.PromiseToPay.update(ptp.id, { status: "kept" });
          results.ptpsMonitored += 1;
        } catch (e) {
          results.errors.push(`Failed to mark PTP ${ptp.id} as kept: ${e.message}`);
        }
      } else if (differenceInDays(new Date(), promiseDateParsed) > 0) {
        // Promise date has passed and amount not paid — mark as broken
        try {
          await base44.asServiceRole.entities.PromiseToPay.update(ptp.id, { status: "broken" });
          // Also escalate the case if applicable
          if (cc) {
            await base44.asServiceRole.entities.CollectionCase.update(cc.id, {
              priority: "critical",
              notes: (cc.notes || "") + `\nBroken PTP on ${format(new Date(), "yyyy-MM-dd")}.`,
            });
          }
          results.ptpsMonitored += 1;
        } catch (e) {
          results.errors.push(`Failed to mark PTP ${ptp.id} as broken: ${e.message}`);
        }
      }
    }

    return Response.json({
      success: true,
      timestamp: format(new Date(), "yyyy-MM-dd HH:mm:ss"),
      results,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});