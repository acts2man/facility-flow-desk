import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const tests = {};

    // Test 1: Check Facility entity schema
    try {
      const schema = await base44.entities.Facility.schema();
      tests.facility_schema = {
        status: 'ok',
        fields: Object.keys(schema.properties || {}),
      };
    } catch (err) {
      tests.facility_schema = { status: 'error', message: err.message };
    }

    // Test 2: Try to list facilities
    try {
      const facilities = await base44.entities.Facility.list();
      tests.list_facilities = {
        status: 'ok',
        count: facilities.length,
      };
    } catch (err) {
      tests.list_facilities = { status: 'error', message: err.message };
    }

    // Test 3: Verify required fields in Facility
    try {
      const requiredFields = ['name', 'telnyx_number', 'is_active', 'welcome_audio_url', 'invalid_option_audio_url'];
      const schema = await base44.entities.Facility.schema();
      const schemaFields = Object.keys(schema.properties || {});
      const missing = requiredFields.filter((f) => !schemaFields.includes(f));

      tests.facility_fields = {
        status: missing.length === 0 ? 'ok' : 'missing_fields',
        required_fields: requiredFields,
        missing: missing,
        present: schemaFields,
      };
    } catch (err) {
      tests.facility_fields = { status: 'error', message: err.message };
    }

    // Test 4: Check Facility IVR Options entity
    try {
      const schema = await base44.entities.FacilityIvrOption?.schema?.();
      tests.facility_ivr_options = {
        status: schema ? 'ok' : 'entity_not_found',
      };
    } catch (err) {
      tests.facility_ivr_options = {
        status: 'entity_missing',
        message: 'FacilityIvrOption entity not created yet',
      };
    }

    return Response.json({
      user: user.email,
      tests,
      summary:
        'Run initializeSupabaseBuckets to create storage buckets. Create FacilityIvrOption entity for menu options.',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});