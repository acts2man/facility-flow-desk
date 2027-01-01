-- 3 billing threads, 1 placement thread. "jane doe" + "bill" only inside message text for two of them.
insert into public.communication_thread (id, inbox_type, department_key, subject, last_message_at, last_message_preview) values
 ('00000000-0000-0000-0000-000000000001','team','billing','Payment received', '2026-09-29', 'x'),
 ('00000000-0000-0000-0000-000000000002','team','billing','Invoice sent',     '2026-12-28', 'y'),
 ('00000000-0000-0000-0000-000000000003','team','billing','Unrelated',        '2026-12-01', 'z'),
 ('00000000-0000-0000-0000-000000000004','team','placement','Placement note', '2026-12-02', 'w');
insert into public.communication_message (thread_id, from_name, subject, body_text) values
 ('00000000-0000-0000-0000-000000000001','Bill Pay','Payment received','Payment for J. Jane Doe BILL Logo'),
 ('00000000-0000-0000-0000-000000000002','Bill Pay','Invoice sent','Invoice Jane Doe Oct bill.com'),
 ('00000000-0000-0000-0000-000000000003','Someone','Unrelated','Nothing here about the person'),
 ('00000000-0000-0000-0000-000000000004','Someone','Placement note','Jane Doe bill discussed by placement');
-- bulk: 30000 filler messages over 6000 threads to check speed at full size
insert into public.communication_thread (id, inbox_type, department_key, subject, last_message_at)
 select gen_random_uuid(), 'team', (array['billing','placement','admin'])[1+g%3], 'Filler '||g, now() - (g||' minutes')::interval from generate_series(1,6000) g;
insert into public.communication_message (thread_id, from_name, from_email, subject, body_text)
 select t.id::text, 'Sender '||g, 'a'||g||'@example.com', 'Re: filler '||g, repeat(md5(g::text||'x')||' lorem ipsum dolor sit amet ', 150)
 from (select id, row_number() over () g from public.communication_thread where subject like 'Filler%') t, generate_series(1,5);
analyze;
