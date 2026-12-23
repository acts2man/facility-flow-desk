// In-memory stand-in for the supabase-js client, for tests that run a real
// edge-function handler. It evaluates the PostgREST filter strings the
// functions build (including nested or()/and()), supports per-call fault
// injection and hooks, and records every Resend-bound call made through the
// stubbed fetch in the tests that use it.
//
// IT DOES NOT MODEL CONCURRENCY. Every call runs to completion, one at a time,
// in JavaScript. Row locks, transaction isolation and two requests racing on
// the same UPDATE are not represented. A hook can interleave a write at a
// chosen point to show what the code does in that order, but a passing test
// here is not evidence that the code is safe under real concurrent requests.

export type Row = Record<string, any>;

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const cmp = (a: any, b: any) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

export function evalCond(row: Row, cond: string): boolean {
  const m = cond.match(/^(and|or)\((.*)\)$/);
  if (m) {
    const parts = splitTop(m[2]);
    return m[1] === "and" ? parts.every((p) => evalCond(row, p)) : parts.some((p) => evalCond(row, p));
  }
  const i1 = cond.indexOf("."), i2 = cond.indexOf(".", i1 + 1);
  const col = cond.slice(0, i1), op = cond.slice(i1 + 1, i2), val = cond.slice(i2 + 1);
  const v = row[col];
  switch (op) {
    case "eq": return v != null && String(v) === val;
    case "neq": return v != null && String(v) !== val;
    case "lt": return v != null && cmp(v, val) < 0;
    case "lte": return v != null && cmp(v, val) <= 0;
    case "gt": return v != null && cmp(v, val) > 0;
    case "gte": return v != null && cmp(v, val) >= 0;
    case "is": return val === "null" ? v == null : String(v) === val;
    default: throw new Error("unsupported op " + op);
  }
}

export type Op = "select" | "update" | "insert";
export interface Fault {
  table: string;
  op: Op;
  match?: (payload: any) => boolean; // patch for update, rows for insert, null for select
  message: string;
  code?: string; // e.g. "23505"
  times?: number; // default 1
}

// Emulates a partial unique index: rows of `table` matching `where` must be
// unique on `cols`. A violating insert/update returns { code: "23505" }.
export interface UniqueIndex { table: string; cols: string[]; where: (r: Row) => boolean; name: string }

class Query {
  private filters: Array<(r: Row) => boolean> = [];
  private mode: Op = "select";
  private patch: Row | null = null;
  private rows: Row[] | null = null;
  private max = Infinity;
  private returning = false;
  constructor(private db: FakeDb, private table: string) {}
  select(_cols?: string) { if (this.mode !== "select") this.returning = true; return this; }
  update(p: Row) { this.mode = "update"; this.patch = p; return this; }
  insert(r: Row | Row[]) { this.mode = "insert"; this.rows = Array.isArray(r) ? r : [r]; return this; }
  eq(c: string, v: any) { this.filters.push((r) => r[c] != null && String(r[c]) === String(v)); return this; }
  neq(c: string, v: any) { this.filters.push((r) => r[c] != null && String(r[c]) !== String(v)); return this; }
  gt(c: string, v: any) { this.filters.push((r) => r[c] != null && cmp(r[c], v) > 0); return this; }
  gte(c: string, v: any) { this.filters.push((r) => r[c] != null && cmp(r[c], v) >= 0); return this; }
  lt(c: string, v: any) { this.filters.push((r) => r[c] != null && cmp(r[c], v) < 0); return this; }
  lte(c: string, v: any) { this.filters.push((r) => r[c] != null && cmp(r[c], v) <= 0); return this; }
  is(c: string, v: any) { this.filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
  in(c: string, vs: any[]) { this.filters.push((r) => vs.map(String).includes(String(r[c]))); return this; }
  not(c: string, op: string, v: string) {
    // PostgREST NULL rules: not.eq drops NULL rows; not.is.<v> keeps rows that are not <v> (NULL included).
    if (op === "eq") { this.filters.push((r) => r[c] != null && String(r[c]) !== String(v)); return this; }
    if (op === "is") {
      const want = v === "null" ? null : v === "true" ? true : v === "false" ? false : v;
      this.filters.push((r) => (r[c] ?? null) !== want);
      return this;
    }
    if (op !== "in") throw new Error("unsupported not op " + op);
    const vals = v.replace(/^\(|\)$/g, "").split(",");
    this.filters.push((r) => r[c] == null || !vals.includes(String(r[c])));
    return this;
  }
  or(expr: string) { this.filters.push((r) => evalCond(r, `or(${expr})`)); return this; }
  order() { return this; }
  limit(n: number) { this.max = n; return this; }
  async maybeSingle() { const out = this.run(); return { data: out.data?.[0] ?? null, error: out.error }; }
  async single() { const out = this.run(); return { data: out.data?.[0] ?? null, error: out.error ?? (out.data?.[0] ? null : { message: "no rows" }) }; }
  then(res: any, rej: any) { try { res(this.run()); } catch (e) { rej(e); } }
  private run(): { data: Row[] | null; error: any } {
    const t = (this.db.tables[this.table] ??= []);
    const payload = this.mode === "update" ? this.patch : this.mode === "insert" ? this.rows : null;
    const fault = this.db.takeFault(this.table, this.mode, payload);
    if (fault) return { data: null, error: { message: fault.message, code: fault.code } };

    if (this.mode === "insert") {
      this.db.hooks.beforeInsert?.(this.table, this.rows!);
      const inserted = this.rows!.map((r) => ({ id: r.id ?? `${this.table}-${this.db.seq}`, ...(this.db.defaults[this.table]?.() ?? {}), ...r, _seq: this.db.seq++ }));
      const clash = this.db.uniqueClash(this.table, inserted, []);
      if (clash) return { data: null, error: { message: `duplicate key value violates unique constraint "${clash}"`, code: "23505" } };
      t.push(...inserted);
      this.db.log.push({ table: this.table, op: "insert", rows: inserted });
      return { data: this.returning ? inserted.map((r) => ({ ...r })) : null, error: null };
    }
    if (this.mode === "update") this.db.hooks.beforeUpdate?.(this.table, this.patch!);
    const hit = t.filter((r) => this.filters.every((f) => f(r)));
    if (this.mode === "update") {
      const after = hit.map((r) => ({ ...r, ...this.patch }));
      const clash = this.db.uniqueClash(this.table, after, hit);
      if (clash) return { data: null, error: { message: `duplicate key value violates unique constraint "${clash}"`, code: "23505" } };
      for (const r of hit) Object.assign(r, this.patch);
      this.db.log.push({ table: this.table, op: "update", patch: this.patch, ids: hit.map((r) => r.id) });
      return { data: this.returning ? hit.map((r) => ({ id: r.id })) : null, error: null };
    }
    const out = hit.slice(0, this.max).map((r) => ({ ...r }));
    this.db.log.push({ table: this.table, op: "select", ids: out.map((r) => r.id) });
    return { data: out, error: null };
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  seq = 1;
  faults: Fault[] = [];
  hooks: { beforeUpdate?: (table: string, patch: Row) => void; beforeInsert?: (table: string, rows: Row[]) => void } = {};
  uniques: UniqueIndex[] = [];
  uniqueClash(table: string, candidates: Row[], replacing: Row[]): string | null {
    for (const u of this.uniques.filter((x) => x.table === table)) {
      const key = (r: Row) => u.cols.map((c) => String(r[c])).join("|");
      const existing = (this.tables[table] ?? []).filter((r) => !replacing.includes(r) && u.where(r)).map(key);
      const seen = new Set(existing);
      for (const c of candidates) {
        if (!u.where(c)) continue;
        const k = key(c);
        if (seen.has(k)) return u.name;
        seen.add(k);
      }
    }
    return null;
  }
  rpcs: Record<string, (args: any) => any> = {};
  // Column defaults applied on insert (mirrors live DEFAULTs such as now()).
  defaults: Record<string, () => Row> = {};
  log: Array<{ table: string; op: Op; [k: string]: any }> = [];
  from(t: string) { return new Query(this, t); }
  async rpc(name: string, args: any) {
    const fn = this.rpcs[name];
    if (!fn) return { data: null, error: { message: "no rpc " + name } };
    return { data: fn(args), error: null };
  }
  auth = { getUser: async () => ({ data: { user: null }, error: { message: "not a user" } }) };
  storage = { from: () => ({ download: async () => ({ data: new Blob([new Uint8Array([37, 80, 68, 70])]), error: null }) }) };
  fail(f: Fault) { this.faults.push({ times: 1, ...f }); }
  takeFault(table: string, op: Op, payload: any): Fault | null {
    const f = this.faults.find((x) => x.table === table && x.op === op && (x.times ?? 1) > 0 && (!x.match || x.match(payload)));
    if (!f) return null;
    f.times = (f.times ?? 1) - 1;
    return f;
  }
  // ids returned by each SELECT on a table, in order
  selectsOn(table: string): string[][] {
    return this.log.filter((e) => e.table === table && e.op === "select").map((e) => e.ids);
  }
}
