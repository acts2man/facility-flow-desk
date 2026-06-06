import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { format } from 'npm:date-fns@3.6.0';

/**
 * Entity automation trigger: runs when PromiseToPay.status is updated to "broken"
 * Sends alert to assigned collector and escalates the collection case to critical.
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const payload = await req.json();
    const { event, data: ptpRecord } = payload;

    // Verify this is a broken PTP status change
    if (event.type !== "update" || !ptpRecord || ptpRecord.status !== "broken") {
      return Response.json({ success: true, message: "Not a broken PTP update, skipping" });
    }

    const results = {
      alertsSent: 0,
      casesEscalated: 0,
      errors: [],
    };

    // ─── Get collection case and resident ───
    const collectionCase = await base44.asServiceRole.entities.CollectionCase.get(ptpRecord.collection_case_id);
    if (!collectionCase) {
      return Response.json({ success: true, message: "No collection case found" });
    }

    const resident = await base44.asServiceRole.entities.Resident.get(collectionCase.resident_id);
    const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";

    // ─── Send alert to collector ───
    if (collectionCase.collector_id) {
      try {
        const subject = "[URGENT] Broken Promise to Pay - Escalated to Critical";
        const body = `ALERT: A promise to pay has been broken.\n\nResident: ${residentName}\nPromised Amount: $${ptpRecord.promised_amount?.toFixed(2) || "—"}\nPromised Date: ${ptpRecord.promise_date}\nAmount Due: $${collectionCase.balance_due?.toFixed(2) || "—"}\n\nThis case has been escalated to CRITICAL priority.\n\nImmediate action required. Please log in and reassess collection strategy.`;

        await base44.integrations.Core.SendEmail({
          to: collectionCase.collector_id,
          subject,
          body,
          from_name: "Collections Manager",
        });

        results.alertsSent += 1;
      } catch (e) {
        results.errors.push(`Failed to email collector: ${e.message}`);
      }
    }

    // ─── Escalate case to critical ───
    try {
      const updatedNotes = (collectionCase.notes || "") + `\n[${format(new Date(), "yyyy-MM-dd HH:mm")}] BROKEN PTP: Promised $${ptpRecord.promised_amount?.toFixed(2) || "—"} by ${ptpRecord.promise_date}. Not received. Escalated to CRITICAL.`;

      await base44.asServiceRole.entities.CollectionCase.update(collectionCase.id, {
        priority: "critical",
        notes: updatedNotes,
      });

      results.casesEscalated += 1;
    } catch (e) {
      results.errors.push(`Failed to escalate case: ${e.message}`);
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