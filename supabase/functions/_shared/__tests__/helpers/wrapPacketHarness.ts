// Test harness for submit-wrap-packet: a fake supabase-js that tells the SERVICE-role client apart from a caller's own
// client and records the order of every call, a fake Storage (signing), and a stub for fetch (HEAD size checks,
// file downloads, Paubox and Resend). No network, no Deno, no real mail, no real attachments.
//
// A test file must hoist its own mock of the one remote import:
//   vi.mock("jsr:@supabase/supabase-js@2", async () => ({ createClient: (await import("./helpers/wrapPacketHarness.ts")).createClient }));

export const SERVICE_KEY = "service-role-key-xxxxxxxxxxxxxxxx";
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
export const ANON_KEY = jwt({ role: "anon", iss: "supabase" });
export const USER = (sub: string) => jwt({ role: "authenticated", sub });
export const SUPABASE_URL = "https://own.supabase.co";
export const OWN = SUPABASE_URL;
export const OWN_HOST = new URL(SUPABASE_URL).host;

/** One login as the database and the auth server would see it. */
export type Login = {
  id: string;
  email: string;
  profile: { id: string; email: string; role: string; is_active: boolean } | null;   // null = no user_profile row
  assignments: { assigned_role: string | null }[] | "error";                          // functional_assignment rows
  bannedUntil?: string | null;
  authRejects?: boolean;                                                              // forged / expired token
};

export const h = {
  logins: {} as Record<string, Login>,                    // by bearer token
  rows: {} as Record<string, any[]>,                      // tables the SERVICE client reads
  events: [] as string[],                                 // ordered: "client:caller", "caller:getUser", "client:service", "service:from:<t>", ...
  fetches: [] as { url: string; method: string; body: any }[],
  signed: [] as { bucket: string; path: string }[],
  writes: [] as { table: string; op: string; payload: any }[],
  contentLength: 1000 as number | null,                   // what a HEAD on a signed URL reports
  signedKind: "sign" as string,                           // path segment the fake Storage puts after /object/ ("sign" is the only valid one)
  signedHost: OWN_HOST as string,                              // host the fake Storage puts in a signed URL
  missingObjects: new Set<string>(),                      // "bucket/path" the fake Storage cannot sign
  mailStatus: 200,                                         // what the email service answers
  protectedSends: new Map<string, { status: "sending" | "sent"; tracking_id: string | null }>(),   // protected_email_send
};
export const resetHarness = () => {
  h.events.length = 0; h.fetches.length = 0; h.signed.length = 0; h.writes.length = 0;
  h.contentLength = 1000; h.signedHost = OWN_HOST; h.signedKind = "sign"; h.missingObjects = new Set(); h.mailStatus = 200;
  h.protectedSends = new Map();
};

/**
 * A real Request that records WHEN (or whether) the handler touches the request body: every way of reading it (json,
 * text, arrayBuffer, blob, formData, the `body` stream) and every clone of it logs "body:read" in h.events.
 */
export class SpyRequest extends Request {
  async json() { h.events.push("body:read"); return super.json(); }
  async text() { h.events.push("body:read"); return super.text(); }
  async arrayBuffer() { h.events.push("body:read"); return super.arrayBuffer(); }
  async blob() { h.events.push("body:read"); return super.blob(); }
  async formData() { h.events.push("body:read"); return super.formData(); }
  get body() { h.events.push("body:read"); return super.body; }
  clone() { const c = super.clone(); Object.setPrototypeOf(c, SpyRequest.prototype); return c as unknown as SpyRequest; }
}

/** protected_email_begin / _finish as the migration writes them (the SQL itself: supabase/tests/protected_email_limit). */
export function protectedEmailRpc(name: string, a: any): { data: any; error: any } {
  const row = h.protectedSends.get(a.p_send_key);
  if (name === "protected_email_begin") {
    if (row?.status === "sent") return { data: { state: "sent", tracking_id: row.tracking_id }, error: null };
    if (row) return { data: { state: "unconfirmed" }, error: null };
    h.protectedSends.set(a.p_send_key, { status: "sending", tracking_id: null });
    return { data: { state: "new" }, error: null };
  }
  if (name === "protected_email_finish") {
    if (a.p_tracking_id) h.protectedSends.set(a.p_send_key, { status: "sent", tracking_id: a.p_tracking_id });
    else if (row?.status === "sending") h.protectedSends.delete(a.p_send_key);
    return { data: null, error: null };
  }
  return { data: null, error: { message: `unknown function ${name}` } };
}

export function createClient(_url: string, key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const who = key === SERVICE_KEY ? "service" : "caller";
  h.events.push(`client:${who}`);
  const login = token ? h.logins[token] : undefined;
  return {
    rpc: async (name: string, args: any) => protectedEmailRpc(name, args),
    auth: {
      getUser: async (t: string) => {
        h.events.push("caller:getUser");
        const l = h.logins[t];
        if (!l || l.authRejects) return { data: { user: null }, error: { message: "bad jwt" } };
        return { data: { user: { id: l.id, banned_until: l.bannedUntil ?? null } }, error: null };
      },
    },
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, _ttl: number) => {
          h.events.push(`${who}:sign`);
          h.signed.push({ bucket, path });
          if (h.missingObjects.has(`${bucket}/${path}`)) return { data: null, error: { message: "Object not found" } };
          const enc = path.split("/").map(encodeURIComponent).join("/");
          return { data: { signedUrl: `https://${h.signedHost}/storage/v1/object/${h.signedKind}/${bucket}/${enc}?token=t` }, error: null };
        },
      }),
    },
    from: (table: string) => {
      h.events.push(`${who}:from:${table}`);
      const filters: ((r: any) => boolean)[] = [];
      let pending: { op: string; payload: any } | null = null;
      const rowsFor = (): any[] | "error" => {
        if (who === "caller") {
          if (table === "user_profile") return login?.profile ? [login.profile] : [];
          if (table === "functional_assignment") {
            if (!login || login.assignments === "error") return "error";
            return login.assignments.map((a) => ({ ...a, user_email: login.email }));
          }
          return [];                                       // a caller's own client reads nothing else here
        }
        return h.rows[table] ?? [];
      };
      const run = () => {
        if (pending) { h.writes.push({ table, op: pending.op, payload: pending.payload }); return { data: null, error: null }; }
        const r = rowsFor();
        if (r === "error") return { data: null, error: { message: "lookup failed" } };
        return { data: r.filter((row) => filters.every((f) => f(row))), error: null };
      };
      const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        in: (c: string, arr: unknown[]) => { filters.push((r) => arr.includes(r[c])); return q; },
        update: (payload: any) => { pending = { op: "update", payload }; return q; },
        insert: (payload: any) => { pending = { op: "insert", payload }; return q; },
        maybeSingle: async () => { const r = run(); return r.error ? r : { data: (r.data as any[])[0] ?? null, error: null }; },
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
}

/** A fetch stand-in: a signed URL reports h.contentLength and downloads as a few bytes; an email POST is recorded and answered. */
export function fakeFetch() {
  return async (url: string, init: any = {}) => {
    const method = (init.method || "GET").toUpperCase();
    h.fetches.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null });
    if (method !== "POST") {
      const headers: Record<string, string> = { "content-type": "application/pdf" };
      if (h.contentLength != null) headers["content-length"] = String(h.contentLength);
      return new Response(method === "HEAD" ? null : "%PDF", { status: 200, headers });
    }
    const n = h.fetches.filter((f) => f.method === "POST").length;
    return new Response(JSON.stringify({ id: `re_${n}`, sourceTrackingId: `tr_${n}` }), { status: h.mailStatus });
  };
}
export const resendCalls = () => h.fetches.filter((f) => f.url.startsWith("https://api.resend.com/"));
/** Every protected email asked for, in plain fields. */
export const mailCalls = () => h.fetches.filter((f) => f.url === "https://api.paubox.com/v1/email/messages").map((f) => {
  const m = f.body.data.message;
  return { url: f.url, raw: m, body: {
    from: m.headers.from, to: m.recipients, cc: m.cc, bcc: m.bcc, reply_to: m.headers["reply-to"], subject: m.headers.subject,
    text: m.content["text/plain"], attachments: m.attachments?.map((a: any) => ({ filename: a.fileName })),
  } as any };
});
export const headCalls = () => h.fetches.filter((f) => f.method === "HEAD");

// ── fixture: one MasterCare Long-Term resident with a full packet, at a care home ──────────────────────────────────
export const RES = "11111111-aaaa-4aaa-8aaa-111111111111";
export const ALIAS_EMAIL = "notification@mastercareplan.com";
export const doc = (type: string, name: string, path: string, o: Record<string, unknown> = {}) => ({
  id: `d-${type}-${name}`, resident_id: RES, document_type: type, document_name: name,
  file_url: `${OWN}/storage/v1/object/public/resident-documents/${path}`, uploaded_at: "2026-11-20T10:00:00Z", ...o,
});
export function fixtureRows(): Record<string, any[]> {
  return {
    app_config: [{ key: "secure_email_mode", value: "on" }],
    resident: [{
      id: RES, first_name: "Avery", last_name: "Testwood", medi_cal_cin: "99999999A", date_of_birth: "1940-05-03",
      move_in_date: "2026-11-01", assigned_facility_id: "fac-1",
    }],
    care_home: [{ facility_id: "fac-1", name: "Oak House", address: "1 Oak St, Sacramento CA" }],
    facility: [{ id: "fac-1", name: "#05 Oak House", facility_phone: "916-555-0100", care_home_license_number: "345678901" }],
    payer_alias: [
      { id: "pa-1", canonical: "kaiser", alias: "Kaiser", wrap_packet_submission_email: null },
      { id: "pa-2", canonical: "mastercare_long_term", alias: "MasterCare Long-Term", wrap_packet_submission_email: ALIAS_EMAIL },
    ],
    resident_document: [
      doc("lic_602", "LIC 602", `${RES}/lic602.pdf`),
      doc("rate_justification", "Rate Justification", `${RES}/rate.pdf`),
      doc("poi_charity_letter", "POI Letter", `${RES}/poi.pdf`),
      doc("mc_scorecard", "Scorecard", `${RES}/score.pdf`),
      doc("discharge_paperwork", "Discharge", `${RES}/discharge.pdf`, {
        file_url: `${OWN}/storage/v1/object/public/discharge-paperwork/${RES}/dis charge (1).pdf`.replace(/ /g, "%20"),
      }),
      doc("wrap_packet_other", "Extra: Care Plan", `${RES}/care plan.pdf`.replace(/ /g, "%20")),
    ],
  };
}

/** The seats, each as a login the auth server and the database would return. */
const assigned = (id: string, email: string, role: string | null, platform = "user"): Login => ({
  id, email, profile: { id, email, role: platform, is_active: true }, assignments: role ? [{ assigned_role: role }] : [],
});
export const ALLOWED_ROLES = [
  "app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator",
];
export const REFUSED_ROLES = [
  // compliance_manager (Team Lead) can open both screens but is NOT allowed to send (leadership decision)
  "compliance_manager", "placement_agent", "it_department", "caregiver", "home_admin", "home_director",
  "care_home_staff", "care_home_admin", "care_home_director", "made_up_role",
];
export function loginsFor(): Record<string, Login> {
  const m: Record<string, Login> = {};
  for (const r of [...ALLOWED_ROLES, ...REFUSED_ROLES]) m[USER(`u-${r}`)] = assigned(`u-${r}`, `${r}@example.com`, r);
  // platform admin, no assignment row -> app_manager (as AuthContext does)
  m[USER("u-padmin")] = assigned("u-padmin", "padmin@example.com", null, "admin");
  // a plain user with no role
  m[USER("u-norole")] = assigned("u-norole", "norole@example.com", null);
  // a platform admin whose real assignment is a refused role keeps that role (AuthContext honours a real assignment)
  m[USER("u-padmin-pa")] = assigned("u-padmin-pa", "padminpa@example.com", "placement_agent", "admin");
  m[USER("u-inactive")] = { ...assigned("u-inactive", "inactive@example.com", "executive_director"), profile: { id: "u-inactive", email: "inactive@example.com", role: "user", is_active: false } };
  m[USER("u-noprofile")] = { ...assigned("u-noprofile", "noprofile@example.com", "executive_director"), profile: null };
  m[USER("u-banned")] = { ...assigned("u-banned", "banned@example.com", "executive_director"), bannedUntil: "2999-01-01T00:00:00Z" };
  m[USER("u-banned-bad-date")] = { ...assigned("u-banned-bad-date", "bb@example.com", "executive_director"), bannedUntil: "not-a-date" };
  m[USER("u-ban-expired")] = { ...assigned("u-ban-expired", "be@example.com", "executive_director"), bannedUntil: "2000-01-01T00:00:00Z" };
  m[USER("u-forged")] = { ...assigned("u-forged", "forged@example.com", "executive_director"), authRejects: true };
  m[USER("u-asgn-error")] = { ...assigned("u-asgn-error", "ae@example.com", "executive_director"), assignments: "error" };
  // two assignment rows: the app takes "the" row by email, so two is a guess -> refused. First row is the allowed one.
  m[USER("u-two-rows")] = { ...assigned("u-two-rows", "tworows@example.com", "executive_director"), assignments: [{ assigned_role: "executive_director" }, { assigned_role: "placement_agent" }] };
  return m;
}
