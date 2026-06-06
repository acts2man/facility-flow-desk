import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { facility_id } = await req.json();

    if (!facility_id) {
      return Response.json({ error: 'facility_id is required' }, { status: 400 });
    }

    // Fetch all default expense profiles for this facility
    const profiles = await base44.asServiceRole.entities.DefaultExpenseProfile.filter({
      facility_id,
    });

    // Sum percentages
    const totalPercentage = profiles.reduce((sum, p) => sum + (p.default_percentage || 0), 0);

    // Validate
    if (totalPercentage !== 100) {
      return Response.json({
        valid: false,
        total: totalPercentage,
        error: `Default expense profile must total 100% (currently ${totalPercentage}%)`,
      }, { status: 400 });
    }

    return Response.json({
      valid: true,
      total: totalPercentage,
      count: profiles.length,
      message: 'Default expense profile is valid',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});