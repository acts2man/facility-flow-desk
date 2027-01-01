-- Turns both AI medication readers off again. Ship it as a new migration to use it.
update public.overseer_rule set value = 'false'::jsonb where key in ('bottle_scan_enabled', 'med_list_read_enabled');
