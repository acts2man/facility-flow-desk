import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://qepeuszaemuuurlpnjfl.supabase.co';
const supabaseAnonKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFlcGV1c3phZW11dXVybHBuamZsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQ1NjM1MzMsImV4cCI6MjA5MDEzOTUzM30.jf6h6qTpBn13VTNG8fYRO42liYXydm8_-dUmTv3d9DM';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);