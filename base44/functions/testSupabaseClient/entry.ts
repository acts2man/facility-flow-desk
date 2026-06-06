import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    console.log('=== SUPABASE CLIENT VERIFICATION ===');
    console.log('Supabase URL:', supabaseUrl);
    console.log('Supabase Key exists:', !!supabaseKey);

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ 
        error: 'Supabase credentials not configured',
        supabaseUrl: supabaseUrl || 'MISSING',
        supabaseKey: supabaseKey ? 'EXISTS' : 'MISSING'
      }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    console.log('Supabase client initialized');

    const bucket = 'resident-photos';
    console.log('Testing bucket:', bucket);

    const { data, error } = await supabase.storage
      .from(bucket)
      .list();

    console.log('List response:', { data, error });

    if (error) {
      return Response.json({
        success: false,
        error: error.message,
        bucket,
        supabaseUrl
      }, { status: 500 });
    }

    return Response.json({
      success: true,
      message: 'Supabase client is working correctly',
      bucket,
      supabaseUrl,
      filesInBucket: data.length,
      files: data
    });

  } catch (error) {
    console.error('Test error:', error.message);
    return Response.json({ 
      error: error.message,
      stack: error.stack 
    }, { status: 500 });
  }
});