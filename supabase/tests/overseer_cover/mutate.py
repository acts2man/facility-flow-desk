#!/usr/bin/env python3
"""Write a MUTANT of the cover migration: one deliberate defect. The proof must fail (or the mutant must not even apply). usage: mutate.py NAME IN OUT"""
import sys, re
name, src, dst = sys.argv[1:4]
s = open(src).read()
def sub(old, new, count=1):
    global s
    if s.count(old) != count:
        sys.exit('mutation %s: expected %d occurrence(s), found %d of: %r' % (name, count, s.count(old), old[:70]))
    s = s.replace(old, new)
M = {
 'M01_no_end_date_test':      lambda: sub("    and c.ends_on >= public.overseer__today()\n", ""),
 'M02_no_start_date_test':    lambda: sub("    and c.starts_on <= public.overseer__today()\n", ""),
 'M03_no_cancel_test':        lambda: sub("  where c.covering_user_id = auth.uid()\n    and c.cancelled_at is null\n", "  where c.covering_user_id = auth.uid()\n"),
 'M04_not_only_overseers':    lambda: sub("    and public.overseer__is_overseer()\n    and exists (select 1 from public.functional_assignment fa", "    and exists (select 1 from public.functional_assignment fa"),
 'M05_covered_may_be_inactive': lambda: sub("join public.user_profile ov on ov.id = c.covered_user_id and coalesce(ov.is_active, false)", "join public.user_profile ov on ov.id = c.covered_user_id"),
 'M06_covered_role_not_checked': lambda: sub("    and exists (select 1 from public.functional_assignment fa\n                where lower(fa.user_email) = lower(ov.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')\n$$;\n\ncreate or replace function public.overseer__work_homes()", "$$;\n\ncreate or replace function public.overseer__work_homes()"),
 'M07_window_60_days':        lambda: (sub("ends_on - starts_on <= 29", "ends_on - starts_on <= 59"), sub("if p_ends_on - p_starts_on > 29 then", "if p_ends_on - p_starts_on > 59 then")),
 'M08_set_open_to_everyone':  lambda: sub("if auth.uid() is null or not public.is_exec() then\n    raise exception 'Only an executive can set overseer cover.'", "if false then\n    raise exception 'Only an executive can set overseer cover.'"),
 'M09_end_open_to_everyone':  lambda: sub("if auth.uid() is null or not public.is_exec() then\n    raise exception 'Only an executive can end overseer cover.'", "if false then\n    raise exception 'Only an executive can end overseer cover.'"),
 'M10_set_writes_by_default': lambda: sub("p_note text default null, p_dry_run boolean default true) returns jsonb", "p_note text default null, p_dry_run boolean default false) returns jsonb"),
 'M11_home_ok_not_wired':     lambda: sub("select p_facility is not null and p_facility in (select public.overseer__work_homes())", "select p_facility is not null and p_facility in (select public.overseer__my_homes())"),
 'M12_resident_access_not_wired': lambda: sub("      and rm.facility_id in (select public.overseer__work_homes()))", "      and rm.facility_id in (select public.overseer__my_homes()))"),
 'M13_everyone_reads_rows':   lambda: sub("  using ((select public.is_exec()) or covered_user_id = (select auth.uid()) or covering_user_id = (select auth.uid()));", "  using (true);"),
 'M14_clients_may_write':     lambda: sub("grant select on public.overseer_cover to authenticated;", "grant all on public.overseer_cover to authenticated;"),
 'M15_any_role_may_cover':    lambda: sub("if v_role is null or v_role not in ('home_overseer', 'compliance_manager', 'home_director', 'executive_director', 'app_manager') then", "if false then"),
 'M16_helpers_to_signed_in':  lambda: sub("public.overseer__work_homes() to service_role;", "public.overseer__work_homes() to service_role, authenticated;"),
 'M17_end_leaves_task_window': lambda: sub("    update public.user_coverage set starts_on = least(starts_on, v_today - 1), ends_on = v_today - 1\n     where id = c.user_coverage_id and covered_user_id = c.covered_user_id and covering_user_id = c.covering_user_id;\n", "    null;\n"),
 'M18_set_skips_task_window': lambda: sub("  insert into public.user_coverage (covered_user_id, covering_user_id, starts_on, ends_on, note, created_by)\n  values (p_covered, p_covering, p_starts_on, p_ends_on, coalesce('Overseer cover: ' || v_note, 'Overseer cover'), v_actor)\n  returning id into v_ucid;\n", ""),
 'M19_no_overlap_guard':      lambda: sub("  if exists (select 1 from public.overseer_cover c\n             where c.covered_user_id = p_covered", "  if false and exists (select 1 from public.overseer_cover c\n             where c.covered_user_id = p_covered"),
 'M20_my_homes_widened':      lambda: sub("  select m from public.overseer__my_homes() as m\n  union\n  select c from public.overseer__cover_homes() as c\n", "  select m from public.overseer__my_homes() as m\n"),
 'M21_today_edit_missing':    lambda: sub("  execute replace(d, v_old, v_new);\nend $today$;\n\n-- ── 5.", "  null;\nend $today$;\n\n-- ── 5."),
}
if name not in M:
    sys.exit('unknown mutation ' + name)
M[name]()
open(dst, 'w').write(s)
