// A small fake of the parts of supabase-js that ai-help-assistant uses: filters (eq / in / ilike / or / order / limit),
// the caller's own client vs the service client, an rpc, auth.getUser, and per-table failure injection. State is module-level
// so a test file can set it before importing the handler.

// The in-memory FakeDb used by the send-invoices / send-collections-reminders edge harness lives in fakeDb.ts
// (restored verbatim from before c807129 replaced this file). Re-exported so `import { FakeDb, Row } from "./fakeSupabase.ts"` keeps working.
export { FakeDb, evalCond } from "./fakeDb.ts";
export type { Row, Op, Fault, UniqueIndex } from "./fakeDb.ts";

export type Seat = {
  id: string; email: string; active: boolean;
  profileRole?: string | null; isAdmin?: boolean;
  fa?: string[];                 // functional_assignment rows (assigned_role), default none
  homes?: string[];              // user_facility_access facility ids
  billing: boolean | "error";    // answer of rpc can_read_billing_data
};
export const SERVICE_KEY = "service-role-key-xxxxxxxxxxxxxxxx";
export const state = {
  seats: {} as Record<string, Seat>,                 // by bearer token
  rows: {} as Record<string, any[]>,
  failTables: new Set<string>(),
  log: { reads: [] as { client: string; table: string; limit?: number }[], rpcs: [] as string[], clients: [] as { key: string; auth: string | null }[] },
};
export const resetLog = () => { state.log.reads.length = 0; state.log.rpcs.length = 0; state.log.clients.length = 0; state.failTables.clear(); };

const likeToRegex = (pat: string) => new RegExp("^" + pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$", "i");

export function createClient(_url: string, key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const who = key === SERVICE_KEY ? "service" : "caller";
  state.log.clients.push({ key, auth });
  const seatByToken = state.seats[token ?? ""];
  return {
    auth: { getUser: async (t: string) => { const s = state.seats[t]; return s ? { data: { user: { id: s.id } }, error: null } : { data: { user: null }, error: { message: "bad jwt" } }; } },
    rpc: async (fn: string) => {
      state.log.rpcs.push(`${who}:${fn}`);
      if (!seatByToken || seatByToken.billing === "error") return { data: null, error: { message: "rpc failed" } };
      return { data: seatByToken.billing, error: null };
    },
    from: (table: string) => {
      const entry: { client: string; table: string; limit?: number } = { client: who, table };
      state.log.reads.push(entry);
      const filters: ((r: any) => boolean)[] = [];
      let lim = Infinity; let order: { col: string; asc: boolean } | null = null;
      const baseRows = (): any[] => {
        const seats = Object.values(state.seats);
        if (table === "user_profile") return seats.map((s) => ({ id: s.id, email: s.email, is_active: s.active, role: s.profileRole ?? "user", is_admin: !!s.isAdmin }));
        if (table === "functional_assignment") return seats.flatMap((s) => (s.fa ?? []).map((r) => ({ user_email: s.email, assigned_role: r })));
        if (table === "user_facility_access") return seats.flatMap((s) => (s.homes ?? []).map((f) => ({ user_email: s.email, facility_id: f })));
        return state.rows[table] ?? [];
      };
      const run = () => {
        if (state.failTables.has(table)) return { data: null, error: { message: "boom " + table } };
        let rows = baseRows().filter((r) => filters.every((f) => f(r)));
        if (order) rows = [...rows].sort((a, b) => (String(a[order!.col] ?? "") < String(b[order!.col] ?? "") ? -1 : 1) * (order!.asc ? 1 : -1));
        return { data: rows.slice(0, lim), error: null };
      };
      const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        in: (c: string, arr: unknown[]) => { filters.push((r) => arr.includes(r[c])); return q; },
        ilike: (c: string, pat: string) => { const re = likeToRegex(pat); filters.push((r) => re.test(String(r[c] ?? ""))); return q; },
        or: (expr: string) => {
          const parts = expr.split(",").map((e) => { const m = /^(\w+)\.ilike\.(.*)$/.exec(e)!; return { c: m[1], re: likeToRegex(m[2]) }; });
          filters.push((r) => parts.some((p) => p.re.test(String(r[p.c] ?? ""))));
          return q;
        },
        order: (c: string, o?: { ascending?: boolean }) => { order = { col: c, asc: o?.ascending !== false }; return q; },
        limit: (n: number) => { lim = n; entry.limit = n; return q; },
        maybeSingle: async () => { const r = run(); return r.error ? r : { data: r.data![0] ?? null, error: null }; },
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
}
