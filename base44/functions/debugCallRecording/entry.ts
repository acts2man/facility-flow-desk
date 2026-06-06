import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    // Get Vita Bella facility
    const facilities = await base44.asServiceRole.entities.Facility.filter({});
    const vitaBella = facilities.find(f => f.name?.toLowerCase().includes('vita bella'));
    
    if (!vitaBella) {
      return Response.json({ error: 'Vita Bella facility not found' }, { status: 404 });
    }

    // Check Base44 CallRecording entity for recent recordings
    const recordings = await base44.asServiceRole.entities.CallRecording.filter({
      facility_id: vitaBella.id,
    });

    // Filter to last hour (3:19-3:20 PM was recent)
    const nowUTC = new Date();
    const oneHourAgo = new Date(nowUTC.getTime() - 60 * 60 * 1000);
    
    const recentRecordings = recordings.filter(r => {
      const recordedAt = new Date(r.recorded_at);
      return recordedAt >= oneHourAgo && recordedAt <= nowUTC;
    });

    // Check Supabase storage
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');
    const supabase = createClient(supabaseUrl, supabaseKey);
    
    const bucketName = `call-recordings-${vitaBella.id}`;
    let supabaseFiles = [];
    let supabaseError = null;

    try {
      const { data, error } = await supabase.storage.from(bucketName).list();
      if (error) {
        supabaseError = error.message;
      } else {
        supabaseFiles = data || [];
      }
    } catch (err) {
      supabaseError = err.message;
    }

    return Response.json({
      facility: vitaBella.name,
      facilityId: vitaBella.id,
      base44_recordings: recentRecordings.map(r => ({
        id: r.id,
        caller: r.caller_number,
        status: r.status,
        recorded_at: r.recorded_at,
        recording_url: r.recording_url,
      })),
      supabase_storage: {
        bucket: bucketName,
        file_count: supabaseFiles.length,
        files: supabaseFiles.slice(0, 10).map(f => ({ name: f.name, updated: f.updated_at })),
        error: supabaseError,
      },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});