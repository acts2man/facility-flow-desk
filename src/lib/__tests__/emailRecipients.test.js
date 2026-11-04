import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  currentToken, replaceCurrentToken, splitAddresses, extractEmail, isValidEmail,
  addressesOfferingSave, cleanAddressList, mergeSuggestions, serverRowToCandidate,
  SERVER_SUGGEST_MIN_CHARS, describeSaveResult,
} from "@/lib/emailRecipients";

const root = resolve(__dirname, "../../..");
const read = (p) => readFileSync(resolve(root, p), "utf8");
const migrationName = readdirSync(resolve(root, "supabase/migrations"))
  .find(f => f.endsWith("_email_recipient_suggestions.sql"));
const migration = read(`supabase/migrations/${migrationName}`);

describe("address field parsing", () => {
  it("finds the address being typed after the last comma or semicolon", () => {
    expect(currentToken("mi")).toEqual({ head: "", token: "mi" });
    expect(currentToken("a@x.com, jo")).toEqual({ head: "a@x.com,", token: "jo" });
    expect(currentToken("a@x.com; b@y.com;  ")).toEqual({ head: "a@x.com; b@y.com;", token: "" });
  });

  it("replaces only the typed part and leaves room for the next address", () => {
    expect(replaceCurrentToken("mi", "mimi@cyberfrost.com")).toBe("mimi@cyberfrost.com, ");
    expect(replaceCurrentToken("a@x.com, jo", "jose.aranda23@gmail.com"))
      .toBe("a@x.com, jose.aranda23@gmail.com, ");
    expect(replaceCurrentToken("anything", "a@x.com", { multiple: false })).toBe("a@x.com");
  });

  it("splits, normalizes and reads Name <addr>", () => {
    expect(splitAddresses(" A@X.com ;b@y.com,, ")).toEqual(["a@x.com", "b@y.com"]);
    expect(extractEmail("Mimi Lee <Mimi@CyberFrost.com>")).toBe("mimi@cyberfrost.com");
    expect(isValidEmail("mimi@cyberfrost.com")).toBe(true);
    expect(isValidEmail("mimi@")).toBe(false);
  });

  it("tidies a field before sending without changing the typed text", () => {
    expect(cleanAddressList("Mimi@CyberFrost.com, ")).toBe("Mimi@CyberFrost.com");
    expect(cleanAddressList(" a@x.com ;; b@y.com , ")).toBe("a@x.com, b@y.com");
    expect(cleanAddressList(" , ")).toBe("");
  });
});

describe("Save as contact boxes", () => {
  const saved = new Set(["mimi@cyberfrost.com"]);

  it("offers only valid, unsaved, non-CRM addresses, once each", () => {
    const offer = addressesOfferingSave(
      ["Mimi@CyberFrost.com, New.Person@Example.com", "new.person@example.com, billing@inbox.sacseniorcarecrm.com", "half@, x@sacseniorcarecrm.com"],
      saved,
    );
    expect(offer).toEqual(["new.person@example.com"]);
  });

  it("offers nothing once the address is a saved contact", () => {
    expect(addressesOfferingSave(["new.person@example.com"], new Set(["new.person@example.com"]))).toEqual([]);
  });

  it("describes save results, reporting failures", () => {
    expect(describeSaveResult(null)).toBeNull();
    expect(describeSaveResult({ created: ["a@x.com"], existed: [], failed: [] }))
      .toEqual({ description: "Saved a@x.com as contact.", failed: false });
    expect(describeSaveResult({ created: [], existed: ["a@x.com"], failed: ["b@y.com"] }).failed).toBe(true);
  });
});

describe("suggestion merge", () => {
  it("keeps server ranking first and fills from the directory, one row per address", () => {
    const server = [{ email: "jose.aranda23@gmail.com" }, { email: "mimi@cyberfrost.com" }];
    const dir = [{ email: "Other@x.com", source: "resident_contact" }, { email: "JOSE.aranda23@gmail.com", source: "user", id: "u1" }];
    const out = mergeSuggestions(server, dir, 8);
    expect(out.map(r => r.email.toLowerCase())).toEqual(["jose.aranda23@gmail.com", "mimi@cyberfrost.com", "other@x.com"]);
    // The directory record (with its real id) replaces the server row.
    expect(out[0].id).toBe("u1");
  });

  it("never labels a server row as a communication_contact record (it has no record id)", () => {
    const c = serverRowToCandidate({ email: "A@X.com", display_name: "A", is_saved_contact: true, use_count: 0 });
    expect(c.source).not.toBe("communication_contact");
    expect(c.email).toBe("a@x.com");
    expect(serverRowToCandidate({ email: "b@y.com", use_count: 3 }).sublabel).toBe("Used 3×");
  });

  it("asks the server from two typed characters", () => {
    expect(SERVER_SUGGEST_MIN_CHARS).toBe(2);
  });
});

describe("SQL access rules match src/lib/threadAccess.js (PR #996 @ 23eced7)", () => {
  const threadAccess = read("src/lib/threadAccess.js");
  const auth = read("src/lib/AuthContext.jsx");
  const setFrom = (src, name) => {
    const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]`));
    return [...m[1].matchAll(/"([a-z_]+)"/g)].map(x => x[1]).sort();
  };
  const quoted = (txt) => [...txt.matchAll(/'([a-z_]+)'/g)].map(x => x[1]);

  // ── The SQL rules, parsed out of email_recipient_access() ──
  const accessFn = migration.slice(
    migration.indexOf("create or replace function public.email_recipient_access()"),
    migration.indexOf("-- 2 ── Suggestions"),
  );
  const grantsBlock = accessFn.match(/case r\.role([\s\S]*?)else '\{\}'::text\[\]/)[1];
  const SQL_GRANTS = Object.fromEntries(
    [...grantsBlock.matchAll(/when '([a-z_]+)'\s+then array\[([^\]]*)\]/g)].map(m => [m[1], quoted(m[2])]),
  );
  const SQL_STANDARD = quoted(accessFn.match(/when g\.sup then array\[([^\]]*)\]/)[1]);
  const SQL_ADMIN_ROLES = quoted(accessFn.match(/where d <> 'admin' or g\.role in \(([^)]*)\)/)[1]);
  const SQL_SUPERVISOR = quoted(accessFn.match(/in \(('executive_director'[^)]*)\), false\) as sup/)[1]);
  const SQL_WORKFORCE = quoted(accessFn.match(/coalesce\(g\.role in \(([^)]*)\), false\)/)[1]);

  // JS model of the SQL, so it can be compared with getAccessibleDepartments.
  function sqlAccess({ role, platformRole = "user", departments = [] }) {
    const sup = platformRole === "admin" || SQL_SUPERVISOR.includes(role);
    if (sup) return { sup, workforce: SQL_WORKFORCE.includes(role), depts: [...SQL_STANDARD].sort() };
    const set = new Set([...departments, ...(SQL_GRANTS[role] || [])]);
    if (!SQL_ADMIN_ROLES.includes(role)) set.delete("admin");
    return { sup, workforce: SQL_WORKFORCE.includes(role), depts: [...set].sort() };
  }

  // Live seats (2026-11-03) and what PR #996 says each one sees.
  const FOUR = ["accounting", "billing", "placement", "resident_services"];
  const SEATS = [
    { who: "Troy (app_manager, platform admin)", role: "app_manager", platformRole: "admin", departments: [],
      depts: ["accounting", "admin", "billing", "placement", "resident_services"], sup: true },
    { who: "Desiree (accounting_manager)", role: "accounting_manager", departments: ["accounting", "placement"], depts: FOUR },
    { who: "Sophia (resident_services_coordinator)", role: "resident_services_coordinator", departments: ["resident_services", "placement", "accounting"], depts: FOUR },
    { who: "Esther (office_manager)", role: "office_manager", departments: ["resident_services", "accounting"],
      depts: ["accounting", "admin", "billing", "placement", "resident_services"], workforce: true },
    { who: "placement agent", role: "placement_agent", departments: ["placement"], depts: ["placement"] },
    { who: "IT", role: "it_department", departments: ["it_department"], depts: ["it_department"] },
    { who: "Una (home_director)", role: "home_director", departments: [], depts: [], workforce: true },
    { who: "compliance manager", role: "compliance_manager", departments: [], depts: [], workforce: true },
    { who: "Talica (caregiver)", role: "caregiver", departments: [], depts: [] },
    { who: "anyone with admin in departments", role: "accounting_manager", departments: ["admin"], depts: FOUR },
  ];

  it.each(SEATS)("$who: SQL grants the inboxes PR #996 grants", (seat) => {
    const got = sqlAccess(seat);
    expect(got.depts).toEqual([...seat.depts].sort());
    expect(got.sup).toBe(!!seat.sup);
    expect(got.workforce).toBe(!!seat.workforce);
  });

  it("matches getAccessibleDepartments / getWorkforceInboxScope when the branch has them", async () => {
    const ta = await import("@/lib/threadAccess");
    if (typeof ta.getAccessibleDepartments !== "function") {
      // PR #996 not merged into this branch yet: the SEATS table above is the check.
      expect(threadAccess).not.toMatch(/ROLE_INBOX_GRANTS/);
      return;
    }
    for (const seat of SEATS) {
      const user = { role: seat.platformRole || "user", departments: seat.departments };
      const js = [...ta.getAccessibleDepartments(user, seat.role)].sort();
      expect(sqlAccess(seat).depts, seat.who).toEqual(js);
      expect(SQL_WORKFORCE.includes(seat.role), seat.who).toBe(ta.getWorkforceInboxScope(seat.role) !== null);
    }
  });

  it("supervisor roles match", () => {
    expect([...SQL_SUPERVISOR].sort()).toEqual(setFrom(threadAccess, "SUPERVISOR_FUNCTIONAL_ROLES"));
    expect(threadAccess).toMatch(/platformRole === "admin"/);
    expect(accessFn).toMatch(/up\.role = 'admin'/);
  });

  it("workforce (LLC inbox) roles: home_director, compliance_manager, office_manager", () => {
    expect([...SQL_WORKFORCE].sort()).toEqual(["compliance_manager", "home_director", "office_manager"]);
    // Same set as the branch's threadAccess.js once #996 (23eced7) is in it.
    if (/office_manager/.test(threadAccess.match(/const WORKFORCE_INBOX_ROLES = [^;]*;/)[0])) {
      expect([...SQL_WORKFORCE].sort()).toEqual(setFrom(threadAccess, "WORKFORCE_INBOX_ROLES"));
    }
    expect(threadAccess).toMatch(/WORKFORCE_DEPARTMENT_KEY = "workforce"/);
    expect(migration).toMatch(/t\.department_key = 'workforce' and acc\.workforce_all/);
  });

  it("only supervisors and office_manager can get the Admin inbox", () => {
    expect(SQL_ADMIN_ROLES).toEqual(["office_manager"]);
    for (const [role, list] of Object.entries(SQL_GRANTS)) {
      if (role !== "office_manager") expect(list, role).not.toContain("admin");
    }
  });

  it("legacy role aliases match AuthContext", () => {
    const block = auth.match(/const LEGACY_ROLE_ALIASES = \{([^}]*)\}/)[1];
    const js = [...block.matchAll(/([a-z_]+): '([a-z_]+)'/g)].map(x => `${x[1]}>${x[2]}`).sort();
    const sql = [...migration.matchAll(/when '([a-z_]+)'\s+then '([a-z_]+)'/g)].map(x => `${x[1]}>${x[2]}`).sort();
    expect(sql).toEqual(js);
  });
});

describe("migration stays in its lane", () => {
  const body = migration.replace(/--[^\n]*/g, "");

  it("adds objects only: no update, delete, drop, alter or truncate", () => {
    expect(body).not.toMatch(/\b(update|delete\s+from|drop|alter|truncate)\b/i);
  });

  it("writes only communication_contact, and touches no resident, lead or billing table", () => {
    const inserts = [...body.matchAll(/insert\s+into\s+([a-z_.]+)/gi)].map(m => m[1]);
    expect(inserts).toEqual(["communication_contact"]);
    // Every table read or written: only the communication / user tables.
    const tables = [...new Set([...body.matchAll(/\b(?:from|join|into|update)\s+(?:public\.)?([a-z_]+)\b/gi)]
      .map(m => m[1].toLowerCase()))].sort();
    expect(tables.filter(t => !["communication_contact", "communication_message", "communication_thread",
      "functional_assignment", "user_profile", "email_recipient_access", "unnest", "jsonb_array_elements_text",
      "regexp_split_to_table", "acc", "addr", "hist", "merged", "msgs", "pat", "q", "saved", "me", "r", "g",
      // keywords / variables, not tables: "join lateral", "revoke … from public", "into v_id"
      "lateral", "public", "v_id"].includes(t))).toEqual([]);
    expect(body).not.toMatch(/\b(?:from|join|into|update)\s+(?:public\.)?(resident|lead|billing_contact|accounting_\w+|\w*invoice\w*|\w*payment\w*|\w*payout\w*)\b/i);
  });

  it("functions run as the caller and are not granted to anon", () => {
    expect(body.match(/security invoker/g)).toHaveLength(3);
    expect(body).not.toMatch(/security definer/i);
    expect(body).not.toMatch(/grant [^;]* to [^;]*anon/i);
  });
});
