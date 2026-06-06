import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { format, parseISO } from 'npm:date-fns@3.6.0';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    // Allow both service role and authenticated users
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const results = {
      emailsSent: 0,
      collectorsNotified: 0,
      errors: [],
    };

    const today = format(new Date(), "yyyy-MM-dd");

    // ─── Fetch all collection cases with overdue follow-ups ───
    const collectionCases = await base44.asServiceRole.entities.CollectionCase.list("-created_date", 500);
    const residents = await base44.asServiceRole.entities.Resident.list();
    const users = await base44.asServiceRole.entities.User.list();

    // Build maps
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
    const userMap = Object.fromEntries(users.map(u => [u.email, u]));

    // Find cases with overdue follow-ups
    const overdueCases = collectionCases.filter(c => 
      c.collector_id &&
      c.status !== "closed" &&
      c.next_follow_up_date &&
      c.next_follow_up_date <= today
    );

    if (overdueCases.length === 0) {
      return Response.json({ success: true, message: "No overdue follow-ups", results });
    }

    // Group by collector
    const byCollector = {};
    for (const c of overdueCases) {
      if (!byCollector[c.collector_id]) byCollector[c.collector_id] = [];
      byCollector[c.collector_id].push(c);
    }

    // Send email to each collector
    for (const [collectorEmail, cases] of Object.entries(byCollector)) {
      try {
        const collector = userMap[collectorEmail];
        if (!collector) continue;

        // Build case summary
        const summary = cases
          .map(c => {
            const resident = residentMap[c.resident_id];
            const name = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";
            return `• ${name} - Balance: $${(c.balance_due || 0).toFixed(2)} - Due: ${c.next_follow_up_date}`;
          })
          .join("\n");

        const subject = `[Collections] ${cases.length} Follow-Up(s) Due Today`;
        const body = `Good morning,\n\nYou have ${cases.length} collection case(s) with follow-ups due today:\n\n${summary}\n\nPlease log in to the Collections dashboard to view details and update status.\n\nThank you,\nCollections Automation`;

        await base44.integrations.Core.SendEmail({
          to: collectorEmail,
          subject,
          body,
          from_name: "Collections Manager",
        });

        results.emailsSent += 1;
        results.collectorsNotified += 1;
      } catch (e) {
        results.errors.push(`Failed to email collector ${collectorEmail}: ${e.message}`);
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