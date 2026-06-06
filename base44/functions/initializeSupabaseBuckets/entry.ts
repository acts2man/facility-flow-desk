/**
 * Initialize Supabase Storage Buckets
 * Run once to create all required buckets with public access
 * 
 * Admin-only function that sets up the complete storage infrastructure
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');

const BUCKETS = {
  'resident-photos': { public: true, description: 'Resident profile images' },
  'resident-documents': { public: true, description: 'Medical records, assessments' },
  'resident-consent': { public: true, description: 'Signed agreements, authorizations' },
  'facility-images': { public: true, description: 'Facility photos, floor plans' },
  'facility-documents': { public: true, description: 'Licenses, compliance docs' },
  'billing-documents': { public: true, description: 'Invoices, statements, receipts' },
  'discharge-paperwork': { public: true, description: 'MasterCare discharge documents' },
  'care-home-activity': { public: true, description: 'Activity logs and photos' },
  'care-home-files': { public: true, description: 'General care home files' },
  'ivr-audio': { public: true, description: 'IVR welcome/menu audio' },
  'call-recordings': { public: true, description: 'Call recordings from Telnyx' },
};

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    // Admin-only access
    if (!user || user.role !== 'admin') {
      return Response.json(
        { error: 'Forbidden: Admin access required' },
        { status: 403 }
      );
    }

    console.log('[initializeSupabaseBuckets] Starting bucket initialization...');

    const results = [];

    for (const [bucketName, config] of Object.entries(BUCKETS)) {
      try {
        // Check if bucket exists
        const listRes = await fetch(
          `${SUPABASE_URL}/storage/v1/bucket/${bucketName}`,
          {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json',
            },
          }
        );

        let bucketExists = listRes.ok;
        let created = false;

        if (!bucketExists) {
          // Create bucket
          const createRes = await fetch(
            `${SUPABASE_URL}/storage/v1/bucket`,
            {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${SUPABASE_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                name: bucketName,
                public: config.public,
              }),
            }
          );

          if (createRes.ok) {
            created = true;
            console.log(`✓ Created bucket: ${bucketName}`);
          } else {
            const error = await createRes.text();
            console.error(`✗ Failed to create bucket ${bucketName}:`, error);
            results.push({ bucket: bucketName, status: 'failed', error });
            continue;
          }
        } else {
          console.log(`✓ Bucket already exists: ${bucketName}`);
        }

        results.push({
          bucket: bucketName,
          status: created ? 'created' : 'exists',
          public: config.public,
          description: config.description,
        });
      } catch (error) {
        console.error(`Error processing bucket ${bucketName}:`, error.message);
        results.push({
          bucket: bucketName,
          status: 'error',
          error: error.message,
        });
      }
    }

    console.log('[initializeSupabaseBuckets] Initialization complete');
    return Response.json({
      success: true,
      message: 'Bucket initialization complete',
      results,
    });
  } catch (error) {
    console.error('[initializeSupabaseBuckets] Fatal error:', error.message);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});