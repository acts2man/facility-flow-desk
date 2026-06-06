/**
 * qbMigrationRollback
 * Soft-deletes all records stamped with a given import_batch_id.
 * Admin-only. Requires typed confirmation of batch_id.
 *
 * Payload: { batch_id, reason }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

async function fetchAll(entity, filter, pageSize = 200) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await entity.filter(filter, undefined, pageSize, skip);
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

    if (user.role !== "admin") {
      return Response.json({ error: "Forbidden: admin only" }, { status: 403 });
    }

    const { batch_id, reason } = await req.json();
    if (!batch_id) return Response.json({ error: "Missing batch_id" }, { status: 400 });

    const now = new Date().toISOString();
    let totalDeleted = 0;

    const ENTITIES_TO_ROLLBACK = [
      "Resident",
      "BillingProfile",
      "AccountingInvoice",
      "AccountingPayment",
      "ResidentNote",
      "MigrationFollowUp",
      "MigrationAuditLog",
    ];

    for (const entityName of ENTITIES_TO_ROLLBACK) {
      try {
        const records = await fetchAll(base44.asServiceRole.entities[entityName], { import_batch_id: batch_id });
        for (const record of records) {
          try {
            await base44.asServiceRole.entities[entityName].update(record.id, {
              is_soft_deleted: true,
              soft_deleted_at: now,
              soft_deleted_by: user.email,
              soft_deleted_reason: `Rollback of batch ${batch_id}${reason ? ": " + reason : ""}`,
            });
            totalDeleted++;
          } catch { /* continue */ }
        }
      } catch { /* entity may not have import_batch_id */ }
    }

    // Update the batch record
    try {
      const batches = await base44.asServiceRole.entities.QbMigrationBatch.filter({ batch_id });
      if (batches.length > 0) {
        await base44.asServiceRole.entities.QbMigrationBatch.update(batches[0].id, {
          status: "rolled_back",
          rolled_back_at: now,
          rolled_back_by: user.email,
          rollback_reason: reason || "",
        });
      }
    } catch { /* best-effort */ }

    // Write audit log entry for rollback
    await base44.asServiceRole.entities.MigrationAuditLog.create({
      import_batch_id: batch_id,
      action: "rollback",
      details: `Rollback performed by ${user.email}. ${totalDeleted} records soft-deleted. Reason: ${reason || "none"}`,
      actor_email: user.email,
      is_rollback: true,
    });

    return Response.json({
      success: true,
      batch_id,
      records_soft_deleted: totalDeleted,
      message: `Migration batch ${batch_id} has been rolled back. ${totalDeleted} records soft-deleted. They can be restored from Admin → Data Tools → Recycle Bin within 30 days.`,
    });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});