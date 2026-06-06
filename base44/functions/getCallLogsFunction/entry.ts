import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL'),
  Deno.env.get('SUPABASE_KEY')
);

Deno.serve(async (req) => {
  try {
    const { fromDate, toDate } = await req.json();

    if (!fromDate || !toDate) {
      return Response.json(
        { error: 'Missing date range parameters' },
        { status: 400 }
      );
    }

    // Query call logs from Supabase
    const { data, error } = await supabase
      .from('call_logs')
      .select(
        `
        id,
        caller_number,
        facility_id,
        facility_name,
        selected_option,
        target_number,
        duration_seconds,
        timestamp
      `
      )
      .gte('timestamp', new Date(fromDate).toISOString())
      .lte('timestamp', new Date(toDate).toISOString())
      .order('timestamp', { ascending: false });

    if (error) {
      console.error('Supabase error:', error);
      return Response.json(
        { error: 'Failed to fetch call logs', details: error.message },
        { status: 500 }
      );
    }

    return Response.json({ callLogs: data || [] });
  } catch (error) {
    console.error('Error:', error);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});