#!/usr/bin/env bash
# Builds the single rolled-back batch for the maintenance-choice proof. Sends nothing.
# Usage: assemble.sh OUT.sql OVERSEER_UUID FACILITY_UUID PRIMARY_UUID MEMBER_A_UUID MEMBER_B_UUID ADMIN_UUID
set -e
d="$(cd "$(dirname "$0")" && pwd)"; root="$d/../../.."
[ $# -eq 7 ] || { echo "usage: $0 OUT.sql OVERSEER FACILITY PRIMARY MEMBER_A MEMBER_B ADMIN"; exit 1; }
out="$1"; shift
mig="$root/supabase/migrations/20261204012000_walkthrough_maintenance_route.sql"
rb="$root/supabase/rollbacks/20261204012000_rollback_walkthrough_maintenance_route.sql"
in="$d/01_rollback_proof.sql.in"
for u in "$@"; do [[ "$u" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "not a uuid: $u"; exit 1; }; done
python3 - "$in" "$mig" "$rb" "$out" "$@" <<'PY'
import sys,re
inp,mig,rb,out,over,fac,pio,ma,mb,adm=sys.argv[1:]
t=open(inp).read()
for k,v in {'@@OVERSEER@@':over,'@@FACILITY@@':fac,'@@PRIMARY@@':pio,'@@MEMBER_A@@':ma,'@@MEMBER_B@@':mb,'@@ADMIN@@':adm}.items(): t=t.replace(k,v)
a=t.index('----- [A] prelude'); b=t.index('----- [B] proof'); c=t.index('----- [C] final report')
A,B,C=t[a:b],t[b:c],t[c:]
open(out,'w').write(A+'\n'+open(mig).read()+'\n'+B+'\n'+open(rb).read()+'\n'+C)
PY
echo "$out $(wc -c < "$out") bytes sha256 $(sha256sum "$out" | cut -c1-16)"
