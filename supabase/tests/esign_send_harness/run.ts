// Runs the real pandadoc-send handler with SignWell / PandaDoc / Supabase faked. Run: deno run -A --import-map=import_map.json run.ts
import PizZip from "npm:pizzip@3.1.7";
import { LIC_604 } from "../../../src/lib/__tests__/fixtures/admissionForms.js";

// the handler imports ../_shared/wrapPacketAccess.ts for the login check; replace it on disk-free basis via a copy of the module text
const fnDir = new URL("../../functions/pandadoc-send/", import.meta.url);
let src = await Deno.readTextFile(new URL("index.ts", fnDir));
src = src.replace('"../_shared/wrapPacketAccess.ts"', `"${new URL("access_stub.ts", import.meta.url).href}"`)
  .replaceAll('"../_shared/', `"${new URL("../../functions/_shared/", import.meta.url).href}`)
  .replace('"jsr:@supabase/supabase-js@2"', `"${new URL("supabase_stub.ts", import.meta.url).href}"`);
const tmp = new URL("_handler_under_test.ts", import.meta.url);
await Deno.writeTextFile(tmp, src);

const z = new PizZip();
z.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
z.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${LIC_604}<w:p><w:r><w:t>Email for notices: ______________________</w:t></w:r></w:p><w:p><w:r><w:t>Mailing address for notices: ______________________</w:t></w:r></w:p></w:body></w:document>`);
const docx: Uint8Array = z.generate({ type: "uint8array" });
const LEAD = "11111111-1111-4111-8111-111111111111", DOC = "22222222-2222-4222-8222-222222222222";

let handler: (r: Request) => Promise<Response>;
(Deno as any).serve = (h: any) => { handler = h; };
for (const [k, v] of Object.entries({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "s", SUPABASE_ANON_KEY: "a", SIGNWELL_API_KEY: "k", PANDADOC_API_KEY: "p" })) Deno.env.set(k, v);
await import(tmp.href);

type Calls = { method: string; url: string; body: any }[];
let calls: Calls = [];
function fakeFetch(opts: { fieldsBySpelling: (spelling: string) => any[]; pdf?: boolean }) {
  let n = 0; const docs: Record<string, string> = {};
  (globalThis as any).fetch = async (url: any, init: any = {}) => {
    const u = String(url), method = init.method || "GET";
    let body: any = null; try { body = typeof init.body === "string" ? JSON.parse(init.body) : null; } catch { /* form */ }
    calls.push({ method, url: u, body });
    const J = (o: any, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
    if (u.includes("signwell.com")) {
      if (method === "POST" && u.endsWith("/documents")) {
        const id = `sw${++n}`;
        const xml = new PizZip(Uint8Array.from(atob(body.files[0].file_base64), (c) => c.charCodeAt(0))).file("word/document.xml")!.asText();
        docs[id] = /\{\{check:/.test(xml) ? "check" : "checkbox"; (globalThis as any).__lastXml = xml;
        return J({ id });
      }
      if (method === "GET") { const id = u.split("/").pop()!; return J({ id, fields: [opts.fieldsBySpelling(docs[id])] }); }
      return J({ ok: true });
    }
    if (u.includes("pandadoc.com")) {
      if (u.includes("?upload")) return J({ id: "pd1" });
      if (method === "GET") return J({ status: "document.draft" });
      return J({ ok: true });
    }
    return J({});
  };
}
const F: any = (globalThis as any).__fake = { docx, inserts: [], updates: [], tables: {} };
function setup(lastName: string, provider?: string) {
  F.inserts.length = 0; F.updates.length = 0; calls = [];
  F.tables = { generated_form: [{ id: DOC, lead_id: LEAD, form: "lic_604", document_name: "LIC 604 Admission Agreement", file_url: `https://x.supabase.co/storage/v1/object/public/resident-documents/${LEAD}/f.docx` }],
    lead: [{ last_name: lastName, target_facility_id: null }], esign_request: [], llc_sender: [], facility: [] };
  if (provider) Deno.env.set("ESIGN_PROVIDER", provider); else Deno.env.delete("ESIGN_PROVIDER");
}
const call = async (payload: any) => (await handler(new Request("http://x", { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify(payload) }))).json();
const recips = { resident: { name: "Test Person", email: "r@example.com" }, responsible_party: { name: "Rp Person", email: "rp@example.com" }, administrator: { name: "Ad Min", email: "a@example.com" } };
const single = (extra: any = {}) => call({ action: "send", source: "lead", document_id: DOC, generated: true, recipients: recips, ...extra });
const packet = (extra: any = {}) => call({ action: "send", source: "lead", document_ids: [DOC], generated: true, recipients: recips, ...extra });
const sentCalls = () => calls.filter((c) => c.url.includes("/send")).length;
const posts = () => calls.filter((c) => c.method === "POST" && c.url.endsWith("/documents"));
let fails = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? "PASS" : "FAIL"}  ${m}`); if (!c) fails++; };
const good = (s: string) => [{ type: "signature", required: true }, { type: "text", required: false }, ...(s ? [{ type: "checkbox", required: true }, { type: "checkbox", required: true }] : [])];

// SignWell, preview + real tags in the Word file
Deno.env.delete("SIGNWELL_BAA_SIGNED"); Deno.env.delete("SIGNWELL_LIVE");
for (const [label, fn] of [["single", single], ["packet", packet]] as const) {
  setup("SignWellTest", "signwell"); fakeFetch({ fieldsBySpelling: () => good("checkbox") });
  let r = await fn({ action: "preview" }); ok(r.success && r.choices >= 1, `${label} preview ok, choices=${r.choices}`);
  setup("SignWellTest", "signwell"); fakeFetch({ fieldsBySpelling: () => good("checkbox") });
  r = await fn();
  const xml: string = (globalThis as any).__lastXml || "";
  ok(r.success === true && r.sent === true, `${label}: sends (${JSON.stringify(r).slice(0, 80)})`);
  ok(posts().length === 1 && posts()[0].body.draft === true, `${label}: created as draft first`);
  ok(sentCalls() === 1, `${label}: exactly one send call after the field check`);
  ok(/\{\{text:\d:n:f1_notice_email\}\}/.test(xml) && /\{\{text:\d:n:f1_notice_address\}\}/.test(xml), `${label}: notice email and address text tags are in the Word file`);
  ok(/\{\{checkbox:\d:y:f1_choice1_accept\}\}/.test(xml) && /\{\{checkbox:\d:y:f1_choice1_decline\}\}/.test(xml), `${label}: accept and decline tags are in the Word file`);
  console.log("   tags in file:", [...xml.matchAll(/\{\{[a-z]+:\d:[yn][^}]*\}\}/g)].map((m) => m[0]).join(" "));
  ok((posts()[0].body.checkbox_groups || []).length >= 1, `${label}: checkbox_groups sent`);
  // fallback spelling
  setup("SignWellTest", "signwell"); fakeFetch({ fieldsBySpelling: (s) => good(s === "check" ? "x" : "") });
  r = await fn();
  ok(r.success && posts().length === 2 && calls.some((c) => c.method === "DELETE") && sentCalls() === 1, `${label}: first spelling stored no tick boxes -> draft deleted, other spelling used, sent once`);
  // never works
  setup("SignWellTest", "signwell"); fakeFetch({ fieldsBySpelling: () => good("") });
  r = await fn();
  ok(r.success === false && /Nothing was sent/.test(r.error) && sentCalls() === 0 && F.inserts.length === 0, `${label}: no tick boxes at all -> nothing sent, nothing recorded (${r.error?.slice(0, 40)})`);
}
// PandaDoc (real resident name, provider unset)
for (const [label, fn] of [["single", single], ["packet", packet]] as const) {
  setup("Smith"); fakeFetch({ fieldsBySpelling: () => [] });
  const r = await fn();
  console.log(`   PandaDoc ${label}:`, JSON.stringify(r).slice(0, 140));
}
try { await Deno.remove(tmp); } catch { /* ignore */ }
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED"); Deno.exit(fails ? 1 : 0);
