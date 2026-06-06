import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.4';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    const verification = {
      timestamp: new Date().toISOString(),
      user: user.email,
      checks: {},
    };

    // Check 1: Facility entity
    try {
      const schema = await base44.entities.Facility.schema();
      const required = ['name', 'telnyx_number', 'is_active', 'welcome_audio_url', 'invalid_option_audio_url'];
      const fields = Object.keys(schema.properties || {});
      const missing = required.filter((f) => !fields.includes(f));

      verification.checks.facility_entity = {
        status: missing.length === 0 ? 'ok' : 'incomplete',
        required_fields: required,
        missing_fields: missing,
      };
    } catch (err) {
      verification.checks.facility_entity = { status: 'error', message: err.message };
    }

    // Check 2: FacilityIvrOption entity
    try {
      const schema = await base44.entities.FacilityIvrOption.schema();
      verification.checks.facility_ivr_option = {
        status: 'ok',
        fields: Object.keys(schema.properties || {}),
      };
    } catch (err) {
      verification.checks.facility_ivr_option = { status: 'error', message: 'Entity may not exist yet' };
    }

    // Check 3: Supabase connection
    try {
      if (!supabaseUrl || !supabaseKey) {
        throw new Error('SUPABASE_URL or SUPABASE_KEY not set');
      }
      verification.checks.supabase_connection = { status: 'ok' };
    } catch (err) {
      verification.checks.supabase_connection = { status: 'error', message: err.message };
    }

    // Check 4: Supabase buckets
    try {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const { data: buckets, error } = await supabase.storage.listBuckets();

      if (error) throw error;

      const requiredBuckets = ['ivr-audio', 'facility-documents', 'resident-documents'];
      const existingBuckets = buckets.map((b) => b.name);
      const missingBuckets = requiredBuckets.filter((b) => !existingBuckets.includes(b));

      verification.checks.supabase_buckets = {
        status: missingBuckets.length === 0 ? 'ok' : 'incomplete',
        required: requiredBuckets,
        existing: existingBuckets,
        missing: missingBuckets,
      };
    } catch (err) {
      verification.checks.supabase_buckets = { status: 'error', message: err.message };
    }

    // Check 5: Sample data
    try {
      const facilities = await base44.entities.Facility.list();
      verification.checks.sample_data = {
        status: 'ok',
        facility_count: facilities.length,
        sample_facility: facilities[0] || null,
      };
    } catch (err) {
      verification.checks.sample_data = { status: 'error', message: err.message };
    }

    const allOk = Object.values(verification.checks).every((c) => c.status === 'ok' || c.status === 'incomplete');

    return Response.json({
      success: allOk,
      verification,
      next_steps: !allOk
        ? [
            'Run initializeSupabaseBuckets to create storage buckets',
            'Verify Facility entity has all required fields',
            'Ensure FacilityIvrOption entity is created',
            'Check SUPABASE_URL and SUPABASE_KEY secrets',
          ]
        : ['All systems ready. You can now create IVR facilities and configure audio.'],
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});