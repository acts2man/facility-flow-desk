import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = "https://ntkmjjfjlipdqxkykrtw.supabase.co";
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im50a21qamZqbGlwZHF4a3lrcnR3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA0Mzg4NDgsImV4cCI6MjA5NjAxNDg0OH0.__Jr1g_iuNx_Wg3Gr1pzOajMpn44GiKHJSNrKfbjJBI";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    storage: typeof window !== "undefined" ? window.localStorage : undefined,
  },
});