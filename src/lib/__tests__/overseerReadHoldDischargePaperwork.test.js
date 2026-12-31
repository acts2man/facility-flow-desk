import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20270103051300_overseer_read_hold_discharge_paperwork.sql'), 'utf8');

describe('overseer may open hold-event discharge paperwork', () => {
  it('adds a hold-event arm gated on the same resident check as the document arm', () => {
    expect(sql).toMatch(/from public\.resident_hold_event h/);
    expect(sql).toMatch(/h\.resident_id::text = split_part\(p_name, '\/', 1\)/);
    const arm = sql.split('from public.resident_hold_event h')[0].split('or (').pop();
    expect(arm).toMatch(/overseer_can_access_resident\(split_part\(p_name, '\/', 1\)\)/);
  });
  it('keeps pg_temp last, the staff-file refusal and the revokes', () => {
    expect(sql).toMatch(/search_path to 'public', 'pg_temp'/);
    expect(sql).toMatch(/when p_bucket = 'discharge-paperwork' then false/);
    expect(sql).toMatch(/revoke all on function public\.overseer_can_read_object\(text, text\) from public, anon/);
  });

  it('also covers every file in discharge_document_urls, and adds that column', () => {
    expect(sql).toMatch(/add column if not exists discharge_document_urls text\[\]/);
    expect(sql).toMatch(/unnest\(coalesce\(h\.discharge_document_urls/);
  });
});
