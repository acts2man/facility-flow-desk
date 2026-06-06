import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://ntkmjjfjlipdqxkykrtw.supabase.co';
const supabaseAnonKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im50a21qamZqbGlwZHF4a3lrcnR3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA0Mzg4NDgsImV4cCI6MjA5NjAxNDg0OH0.__Jr1g_iuNx_Wg3Gr1pzOajMpn44GiKHJSNrKfbjJBI';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);