import json, re, sys, hashlib, difflib, subprocess
live_file, v1_file, v2_file, p994_file = sys.argv[1:5]
NAMES = ['log_collection_effort','apply_collection_effort_followup','payment_clears_collections_queue']

outer = json.loads(open(live_file, encoding='utf-8').read())
raw = outer['result']
i = raw.index('[{'); j = raw.rindex('}]') + 2
rows = json.loads(raw[i:j])
live = {}
print("== integrity: md5(pg_get_functiondef text as received) vs md5 computed inside Postgres ==")
for r in rows:
    m = hashlib.md5(r['def'].encode('utf-8')).hexdigest()
    ok = (m == r['live_md5'])
    print(f"  {r['proname']:36s} postgres={r['live_md5']} local={m} {'MATCH' if ok else 'MISMATCH'}")
    assert ok
    live[r['proname']] = r['def']

def split_fn(text, name):
    """return (header_attrs, body) of 'create or replace function [public.]name(' ... $tag$ body $tag$"""
    m = re.search(r'create or replace function (?:public\.)?' + name + r'\s*\(', text, re.I)
    if not m: return None
    start = m.start()
    d = re.compile(r'\$([A-Za-z_]*)\$').search(text, m.end())
    tag = d.group(0)
    end = text.index(tag, d.end())
    header = text[start:d.start()]
    body = text[d.end():end]
    return header, body

def attrs(header):
    h = ' '.join(header.split()).lower()
    out = []
    out.append('security definer' if 'security definer' in h else 'security invoker')
    m = re.search(r'language (\w+)', h); out.append('language ' + (m.group(1) if m else '?'))
    m = re.search(r"set search_path to '?(\w+)'?", h); out.append('search_path ' + (m.group(1) if m else '-'))
    m = re.search(r'returns (\w+)', h); out.append('returns ' + (m.group(1) if m else '?'))
    return out

def norm(body):
    return [l.rstrip() for l in body.replace('\r\n','\n').strip('\n').split('\n')]

def load(path_or_ref):
    return open(path_or_ref, encoding='utf-8').read() if not path_or_ref.startswith('git:') else subprocess.check_output(['git','show',path_or_ref[4:]], text=True)

srcs = {'v1 (210802d4 migration)': load(v1_file), 'v2 (this proposal)': load(v2_file), 'PR #994 (581583ff)': load(p994_file)}

def compare(label_a, a, label_b, b, name):
    print(f"\n#### {name}: {label_a}  -->  {label_b}")
    if a is None or b is None:
        print("   not defined in", label_a if a is None else label_b); return
    ha, ba = a; hb, bb = b
    aa, ab = attrs(ha), attrs(hb)
    print("   attributes:", "IDENTICAL" if aa == ab else f"DIFFER {aa} vs {ab}", f"({', '.join(aa)})")
    na, nb = norm(ba), norm(bb)
    if na == nb:
        print("   body: IDENTICAL (0 differing lines)"); return
    d = list(difflib.unified_diff(na, nb, fromfile=label_a, tofile=label_b, lineterm='', n=2))
    adds = sum(1 for l in d if l.startswith('+') and not l.startswith('+++'))
    dels = sum(1 for l in d if l.startswith('-') and not l.startswith('---'))
    print(f"   body: DIFFERS (+{adds} / -{dels} lines)")
    print('\n'.join('   ' + l for l in d))

for name in NAMES:
    print("\n" + "="*100 + f"\n{name}\n" + "="*100)
    lv = split_fn(live[name], name)
    cand = {k: split_fn(v, name) for k, v in srcs.items()}
    compare('LIVE', lv, 'v1 (210802d4 migration)', cand['v1 (210802d4 migration)'], name)
    compare('LIVE', lv, 'PR #994 (581583ff)', cand['PR #994 (581583ff)'], name)
    compare('v1 (210802d4 migration)', cand['v1 (210802d4 migration)'], 'PR #994 (581583ff)', cand['PR #994 (581583ff)'], name)
    compare('v1 (210802d4 migration)', cand['v1 (210802d4 migration)'], 'v2 (this proposal)', cand['v2 (this proposal)'], name)
