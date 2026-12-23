// Test harness for render-payment-receipt: a fake supabase-js that tells the SERVICE-role client apart from a
// caller's own client and records the order of every call, plus a recording stand-in for pdf-lib so the drawn
// layout can be compared. No network, no Deno, no real PDF.
//
// A test file must hoist its own mocks of the two remote imports:
//   vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", async () => ({ createClient: (await import("./helpers/receiptHarness.ts")).createClient }));
//   vi.mock("https://esm.sh/pdf-lib@1.17.1", async () => (await import("./helpers/receiptHarness.ts")).pdfLibModule);

export const SERVICE_KEY = "service-role-key-xxxxxxxxxxxxxxxx";
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
export const ANON_KEY = jwt({ role: "anon", iss: "supabase" });
export const USER = (sub: string) => jwt({ role: "authenticated", sub });

/** One login as the database would see it. money = what can_use_billing_money_tables() returns for it. */
export type Login = {
  id: string;
  profile: { id: string; is_active: boolean } | null;   // null = no user_profile row
  money: true | false | "error" | null;                  // null = the RPC returns null
  authRejects?: boolean;                                 // the auth server refuses this token (forged / expired)
};

export const h = {
  logins: {} as Record<string, Login>,                   // by bearer token
  rows: {} as Record<string, any[]>,
  events: [] as string[],                                // ordered: "caller:getUser", "caller:rpc:<fn>", "service:from:<table>" ...
  ops: [] as unknown[],                                  // every pdf-lib draw call, in order
  fetches: [] as { url: string; body: any }[],           // Resend calls
};
export const resetHarness = () => { h.events.length = 0; h.ops.length = 0; h.fetches.length = 0; };

export function createClient(_url: string, key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const who = key === SERVICE_KEY ? "service" : "caller";
  h.events.push(`client:${who}`);
  const login = token ? h.logins[token] : undefined;
  return {
    auth: {
      getUser: async (t: string) => {
        h.events.push("caller:getUser");
        const l = h.logins[t];
        return l && !l.authRejects ? { data: { user: { id: l.id } }, error: null } : { data: { user: null }, error: { message: "bad jwt" } };
      },
    },
    rpc: async (fn: string) => {
      h.events.push(`${who}:rpc:${fn}`);
      if (!login || login.money === "error") return { data: null, error: { message: "rpc failed" } };
      return { data: login.money, error: null };
    },
    from: (table: string) => {
      h.events.push(`${who}:from:${table}`);
      const filters: ((r: any) => boolean)[] = [];
      const rowsFor = (): any[] => {
        if (who === "caller" && table === "user_profile") return login?.profile ? [login.profile] : [];
        if (who === "caller") return [];                  // a caller's own client reads nothing else here
        return h.rows[table] ?? [];
      };
      const run = () => ({ data: rowsFor().filter((r) => filters.every((f) => f(r))), error: null });
      const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        in: (c: string, arr: unknown[]) => { filters.push((r) => arr.includes(r[c])); return q; },
        maybeSingle: async () => { const r = run(); return { data: r.data[0] ?? null, error: null }; },
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
}

// ── pdf-lib stand-in: records what is drawn, deterministic text widths ──────────
class Page {
  drawText(s: string, o: any) { h.ops.push(["text", String(s), o.x, o.y, o.size, o.font?.name, o.color]); }
  drawRectangle(o: any) { h.ops.push(["rect", o.x, o.y, o.width, o.height, o.color]); }
  drawLine(o: any) { h.ops.push(["line", o.start, o.end, o.thickness, o.color]); }
}
const font = (name: string) => ({ name, widthOfTextAtSize: (s: string, size: number) => String(s).length * size * 0.5 });
export const pdfLibModule = {
  PDFDocument: {
    create: async () => ({
      addPage: (size: unknown) => { h.ops.push(["page", size]); return new Page(); },
      embedFont: async (name: string) => font(name),
      save: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]),   // "%PDF-1.7"
    }),
  },
  StandardFonts: { Helvetica: "Helvetica", HelveticaBold: "Helvetica-Bold" },
  rgb: (r: number, g: number, b: number) => ({ r, g, b }),
};

// ── fixture: one resident, a split check (two live parts + a soft-deleted part + a card fee), and a stranger ───
export const IDS = {
  P1: "11111111-aaaa-4aaa-8aaa-111111111111",   // anchor, check 5551, $1,500
  P2: "22222222-aaaa-4aaa-8aaa-222222222222",   // live sibling of P1, $500
  P3: "33333333-aaaa-4aaa-8aaa-333333333333",   // soft-deleted sibling of P1
  P4: "44444444-aaaa-4aaa-8aaa-444444444444",   // a soft-deleted payment on its own
  P5: "55555555-aaaa-4aaa-8aaa-555555555555",   // SAME reference + date, DIFFERENT resident
  P6: "66666666-aaaa-4aaa-8aaa-666666666666",   // card surcharge row sharing P1's reference + date
};
export function fixtureRows(): Record<string, any[]> {
  const pay = (id: string, o: Record<string, unknown> = {}) => ({
    id, resident_id: "res-1", payer_alias_id: "pa-1", invoice_id: "inv-1", amount: 1500, payment_date: "2026-11-20",
    method: "check", reference_number: "5551", is_soft_deleted: false, payment_kind: "care", ...o,
  });
  return {
    accounting_payment: [
      pay(IDS.P1),
      pay(IDS.P2, { invoice_id: "inv-2", amount: 500 }),
      pay(IDS.P3, { invoice_id: "inv-2", amount: 999, is_soft_deleted: true }),
      pay(IDS.P4, { is_soft_deleted: true, reference_number: "9999" }),
      pay(IDS.P5, { resident_id: "res-2", amount: 7 }),
      pay(IDS.P6, { amount: 45, payment_kind: "card_surcharge" }),
    ],
    accounting_invoice: [
      { id: "inv-1", number: "LLC0005-INV-2026-0001", facility_id: "fac-1" },
      { id: "inv-2", number: "LLC0005-INV-2026-0002", facility_id: "fac-1" },
    ],
    facility: [{ id: "fac-1", name: "#05 Oak House", address: "1 Oak St, Sacramento CA", facility_type: "rcfe" }],
    resident: [
      { id: "res-1", first_name: "Avery", last_name: "Testwood" },
      { id: "res-2", first_name: "Bo", last_name: "Lee" },
    ],
    payer_alias: [{ id: "pa-1", alias: "Kaiser", canonical: "kaiser" }],
    app_config: [],
  };
}
