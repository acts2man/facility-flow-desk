// Supabase project coordinates, split out from supabaseClient.js so a surface
// that must NOT pull in the Supabase JS client can still reach the project.
//
// The hosted checkout page (src/pages/PayPage.jsx) is the reason this exists: it
// is a lazy, isolated bundle served to families with no CRM login, it talks to
// exactly one anonymous edge function over plain fetch, and importing the client
// there would drag auth, realtime and the rest of supabase-js into a page that
// needs none of it.
//
// The anon key is public by design — it ships in the browser bundle and is
// governed by RLS. Nothing service-role belongs in this file.

export const SUPABASE_URL = 'https://ntkmjjfjlipdqxkykrtw.supabase.co';

export const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im50a21qamZqbGlwZHF4a3lrcnR3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA0Mzg4NDgsImV4cCI6MjA5NjAxNDg0OH0.__Jr1g_iuNx_Wg3Gr1pzOajMpn44GiKHJSNrKfbjJBI';

/** Base URL for Supabase Edge Functions on this project. */
export const SUPABASE_FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1`;
