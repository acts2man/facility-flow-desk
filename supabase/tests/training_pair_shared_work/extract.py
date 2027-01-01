"""Writes the newest committed definition of each overseer function the proof needs (everything before the migration under test), so the
proof runs the REAL bodies, never retyped ones.  usage: extract.py <migrations dir> <stamp under test> <out.sql>"""
import glob, os, re, sys
mdir, stamp, out = sys.argv[1:4]
START = '''walkthrough_start walkthrough_save_answers mar_check_start mar_check_save mar_check_submit scorecard_start scorecard_save scorecard_submit walkthrough_submit can_see_task overseer__role_of
overseer__own_homes_of effective_actor_uuid overseer__is_overseer overseer__today overseer__week_start overseer_cover_set overseer_cover_end
task_walkthrough_item_guard task_mar_check_item_guard task_due_date_guard maintenance_proof__can_read maintenance_proof__can_upload
maintenance_proof__can_review maintenance_proof_add maintenance_proof_status maintenance_proof_submit walkthrough_training_can_view
walkthrough_training_view walkthrough_training_can_read_photo overseer__duty_homes'''.split()
defs = {}
for f in sorted(glob.glob(os.path.join(mdir, '*.sql'))):
    if os.path.basename(f)[:14] >= stamp: continue
    s = open(f, encoding='utf-8').read()
    for m in re.finditer(r'create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?(\w+)"?\s*\(', s, re.I):
        b = re.compile(r'as\s+(\$\w*\$)', re.I).search(s, m.end())
        if not b: continue
        e = s.find(b.group(1), b.end())
        if e < 0: continue
        end = s.find(';', e)
        if end > 0: defs[m.group(1)] = s[m.start():end + 1]
need, todo = [], list(START)
skip = {'is_exec', 'normalize_role', 'is_work_day'}  # in the fixture (read from live)
while todo:
    n = todo.pop(0)
    if n in need or n in skip or n not in defs: continue
    need.append(n)
    todo += [x for x in re.findall(r'public\.(\w+)\s*\(', defs[n]) if x in defs]
open(out, 'w', encoding='utf-8').write('set check_function_bodies = off;\n' + '\n'.join(re.sub(r'^create\s+function', 'create or replace function', defs[n], flags=re.I) for n in need) + '\n')
print(len(need), 'functions')
