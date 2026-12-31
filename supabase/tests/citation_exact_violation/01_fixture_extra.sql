-- Added before 20270103150700: overseer_rule as live has it (key text pk, value jsonb, note, updated_at, updated_by). Nothing here is live data.
create table if not exists public.overseer_rule (key text primary key, value jsonb not null, note text,
  updated_at timestamptz default now(), updated_by uuid);
