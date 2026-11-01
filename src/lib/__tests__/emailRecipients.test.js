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

describe("SQL access rules match src/lib/threadAccess.js", () => {
  const threadAccess = read("src/lib/threadAccess.js");
  const auth = read("src/lib/AuthContext.jsx");
  const setFrom = (src, name) => {
    const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]`));
    return [...m[1].matchAll(/"([a-z_]+)"/g)].map(x => x[1]).sort();
  };

  it("supervisor roles match", () => {
    const sql = migration.match(/in \(('executive_director'[^)]*)\), false\)/)[1];
    const sqlRoles = [...sql.matchAll(/'([a-z_]+)'/g)].map(x => x[1]).sort();
    expect(sqlRoles).toEqual(setFrom(threadAccess, "SUPERVISOR_FUNCTIONAL_ROLES"));
    expect(threadAccess).toMatch(/platformRole === "admin"/);
    expect(migration).toMatch(/me\.role = 'admin'/);
  });

  it("workforce (LLC inbox) roles match", () => {
    const sql = migration.match(/me\.frole in \(([^)]*)\)/)[1];
    const sqlRoles = [...sql.matchAll(/'([a-z_]+)'/g)].map(x => x[1]).sort();
    expect(sqlRoles).toEqual(setFrom(threadAccess, "WORKFORCE_INBOX_ROLES"));
    expect(threadAccess).toMatch(/WORKFORCE_DEPARTMENT_KEY = "workforce"/);
    expect(migration).toMatch(/t\.department_key = 'workforce' and acc\.workforce_all/);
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
    expect(body).not.toMatch(/\b(resident|lead|billing_contact|accounting_\w+|invoice\w*|payment\w*|payout\w*|contractor_payment)\b/i);
  });

  it("functions run as the caller and are not granted to anon", () => {
    expect(body.match(/security invoker/g)).toHaveLength(3);
    expect(body).not.toMatch(/security definer/i);
    expect(body).not.toMatch(/grant [^;]* to [^;]*anon/i);
  });
});
