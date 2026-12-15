import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NOTE_TYPES, NOTE_TYPE_MATRIX } from "@/lib/permissions";
import { unwrapNoteRpc, noteRpcErrorCode, noteRpcErrorText, NOTE_RPC_ERROR_TEXT } from "@/lib/noteRpcResult";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const MIG = read("supabase/migrations/20261212060500_notes_close_direct_update.sql");
const SQL = MIG.replace(/^\s*--.*$/gm, ""); // code only

const CLIENT_FUNCTIONS = [
  ["note_edit", "uuid, text"],
  ["note_set_pinned", "uuid, boolean"],
  ["note_soft_delete", "uuid"],
  ["note_restore", "uuid"],
  ["note_complete_follow_up", "uuid, text"],
  ["note_snooze_follow_up", "uuid, date, text, text"],
  ["note_request_snooze_approval", "uuid"],
  ["note_reassign_follow_up", "uuid, uuid, text"],
];

function body(name) {
  const re = new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$function\\$;`, "i");
  const m = SQL.match(re);
  if (!m) throw new Error(`function ${name} not found in migration`);
  return m[0];
}

describe("migration: every client-callable note function is a locked definer", () => {
  for (const [name] of CLIENT_FUNCTIONS) {
    it(`${name}: security definer, search_path = public, signed-in check, row-count check`, () => {
      const b = body(name);
      expect(b).toMatch(/security definer/i);
      expect(b).toMatch(/set search_path = public/i);
      expect(b).toMatch(/auth\.uid\(\)/);
      expect(b).toMatch(/not_authorized/);
      expect(b).toMatch(/get diagnostics\s+\w+\s*=\s*row_count/i);
      expect(b).toMatch(/update_failed/);
    });
  }
  it("revokes public and anon and grants authenticated for all eight, with explicit argument lists", () => {
    for (const [name, args] of CLIENT_FUNCTIONS) {
      expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${name}\\(${args}\\) from public, anon;`, "i"));
      expect(SQL).toMatch(new RegExp(`grant execute on function public\\.${name}\\(${args}\\) to authenticated;`, "i"));
    }
  });
  it("internal helpers are not executable by any client role", () => {
    for (const h of ["note_type_allowed(text, text)", "note_actor_role()", "note_overseer_ok(uuid, text)", "note_follow_up_actor_ok(uuid, text)"]) {
      expect(SQL).toContain(`revoke all on function public.${h} from public, anon, authenticated;`);
    }
  });
  it("the overseer rule is rebuilt in every function that touches resident_note via the one helper", () => {
    for (const name of ["note_edit", "note_set_pinned", "note_soft_delete", "note_restore"]) {
      expect(body(name)).toMatch(/note_overseer_ok\(n\.resident_id, n\.note_type\)/);
    }
    for (const name of ["note_complete_follow_up", "note_snooze_follow_up", "note_request_snooze_approval", "note_reassign_follow_up"]) {
      expect(body(name)).toMatch(/note_follow_up_actor_ok\(/);
    }
    expect(SQL).toMatch(/overseer_lock_applies\(\)/);
    expect(SQL).toMatch(/overseer_can_access_resident\(/);
  });
  it("complete and snooze refuse a follow-up that is not open", () => {
    expect(body("note_complete_follow_up")).toMatch(/follow_up_not_open/);
    expect(body("note_snooze_follow_up")).toMatch(/follow_up_not_open/);
  });
  it("Option A: no 'must be the assignee' check", () => {
    for (const name of ["note_complete_follow_up", "note_snooze_follow_up", "note_request_snooze_approval", "note_reassign_follow_up"]) {
      expect(body(name)).not.toMatch(/assigned_to_user_id\s*=\s*(v_uid|auth\.uid\(\))/i);
      expect(body(name)).not.toMatch(/assigned_to_user_id\s*<>\s*(v_uid|auth\.uid\(\))/i);
    }
  });
  it("edit / delete / restore / pin keep the live override list and do NOT re-add accounting_manager", () => {
    for (const name of ["note_edit", "note_set_pinned", "note_soft_delete", "note_restore"]) {
      const b = body(name);
      expect(b).toContain("v_role in ('app_manager','executive_director','admin')");
      expect(b).not.toMatch(/accounting_manager/);
    }
  });
  it("note_set_pinned uses the note_edit gate (author inside 24 hours)", () => {
    expect(body("note_set_pinned")).toMatch(/interval '24 hours'/);
    expect(body("note_edit")).toMatch(/interval '24 hours'/);
  });
  it("drops the old two-argument reassign so there is exactly one overload", () => {
    expect(SQL).toMatch(/drop function if exists public\.note_reassign_follow_up\(uuid, uuid\);/i);
  });
  it("reassign: one assignee only, the other column NULLed, history entry written", () => {
    const b = body("note_reassign_follow_up");
    expect(b).toMatch(/invalid_assignee/);
    expect(b).toMatch(/assignee_not_found/);
    expect(b).toMatch(/'reassigned'/);
    expect(b).toMatch(/new_assignee_role/);
  });
});

describe("migration: the direct UPDATE is closed and nothing else moves", () => {
  it("drops the three update policies", () => {
    for (const t of ["resident_note", "care_note", "note_follow_up"]) {
      expect(SQL).toMatch(new RegExp(`drop policy if exists ${t}_update_authenticated on public\\.${t};`, "i"));
      expect(SQL).toMatch(new RegExp(`revoke update on public\\.${t} from public, anon, authenticated;`, "i"));
    }
  });
  it("leaves INSERT, SELECT and the overseer restrictive policies alone", () => {
    expect(SQL).not.toMatch(/(create|drop|alter) policy[^;]*(select|insert)_authenticated/i);
    expect(SQL).not.toMatch(/resident_note_overseer/);
    expect(SQL).not.toMatch(/revoke insert|revoke select/i);
  });
  it("ends by reloading the PostgREST schema cache", () => {
    expect(SQL.trim().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
  it("contains nothing the release gate holds a migration for", () => {
    expect(SQL).not.toMatch(/\b(delete\s+from|truncate|drop\s+(table|column|type|schema|database))\b/i);
    expect(SQL).not.toMatch(/alter\s+column[^;]*\btype\b/i);
    expect(SQL).not.toMatch(/accounting_(invoice|payment)|billing_profile|payer_alias|invoice_line_item/i);
  });
});

describe("note_type_allowed() is a SQL copy of NOTE_TYPE_MATRIX", () => {
  const fn = body("note_type_allowed");
  const caseBlock = fn.slice(fn.indexOf("case"), fn.indexOf("end,"));
  const parseList = (s) => [...s.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

  it("care-only roles match", () => {
    const m = caseBlock.match(/in \(([^)]*)\) then p_note_type = 'care'/);
    const sqlCareOnly = parseList(m[1]).sort();
    const jsCareOnly = Object.entries(NOTE_TYPE_MATRIX).filter(([, t]) => t.length === 1 && t[0] === "care").map(([r]) => r).sort();
    expect(sqlCareOnly).toEqual(jsCareOnly);
  });
  it("all-five roles match", () => {
    const m = caseBlock.match(/in \(([^)]*)\)\s*then p_note_type in \(([^)]*)\)/);
    const sqlRoles = parseList(m[1]).sort();
    expect(parseList(m[2]).sort()).toEqual([...NOTE_TYPES].sort());
    const jsAll = Object.entries(NOTE_TYPE_MATRIX).filter(([, t]) => t.length === NOTE_TYPES.length).map(([r]) => r).sort();
    expect(sqlRoles).toEqual(jsAll);
  });
  it("every role in the JS matrix is covered by exactly one SQL branch, and nothing else is", () => {
    const sqlRoles = parseList(caseBlock.replace(/p_note_type in \([^)]*\)/g, "").replace(/p_note_type = 'care'/g, ""));
    expect(new Set(sqlRoles)).toEqual(new Set(Object.keys(NOTE_TYPE_MATRIX)));
    expect(sqlRoles.length).toBe(new Set(sqlRoles).size);
  });
});

describe("client: no direct write to the three tables remains", () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : walk(p);
    return /\.(js|jsx|ts|tsx)$/.test(e.name) ? [p] : [];
  });
  it("no .update( / .upsert( / .delete( on ResidentNote, CareNote or NoteFollowUp anywhere in src", () => {
    const bad = [];
    for (const f of walk(path.join(ROOT, "src"))) {
      const t = fs.readFileSync(f, "utf8");
      if (/\b(ResidentNote|CareNote|NoteFollowUp)\s*\??\.\s*(update|upsert|delete|bulkUpdate)\b/.test(t)) bad.push(path.relative(ROOT, f));
    }
    expect(bad).toEqual([]);
  });
  it("ResidentNotesTab calls the RPC routes for pin and reassign", () => {
    const t = read("src/components/notes/ResidentNotesTab.jsx");
    expect(t).toContain('invoke("pinNote"');
    expect(t).toContain('invoke("reassignFollowUp"');
    expect(t).toContain("unwrapNoteRpc");
  });
  it("base44Client routes pinNote and reassignFollowUp to the new functions with the right arguments", () => {
    const t = read("src/api/base44Client.js");
    const pin = t.match(/pinNote:\s*\{[\s\S]*?\n  \},/)[0];
    expect(pin).toContain("rpc: 'note_set_pinned'");
    expect(pin).toContain("p_note_id: p.note_id");
    expect(pin).toContain("p_pinned: p.pinned");
    const re = t.match(/reassignFollowUp:\s*\{[\s\S]*?\n  \},/)[0];
    expect(re).toContain("rpc: 'note_reassign_follow_up'");
    expect(re).toContain("p_new_assignee_user_id: p.new_assignee_user_id ?? null");
    expect(re).toContain("p_new_assignee_role: p.new_assignee_role ?? null");
  });
});

describe("noteRpcResult", () => {
  it("passes a success result through untouched", () => {
    const r = { data: { success: true } };
    expect(unwrapNoteRpc(r)).toBe(r);
    expect(noteRpcErrorCode(r)).toBeNull();
  });
  it("throws on { error } so a refusal can never show as success", () => {
    expect(() => unwrapNoteRpc({ data: { error: "not_authorized" } })).toThrow("not_authorized");
    try { unwrapNoteRpc({ data: { error: "update_failed" } }); } catch (e) { expect(e.code).toBe("update_failed"); }
  });
  it("a missing or empty result is not an error", () => {
    expect(noteRpcErrorCode(undefined)).toBeNull();
    expect(noteRpcErrorCode({ data: null })).toBeNull();
    expect(noteRpcErrorCode({ data: { error: "" } })).toBeNull();
  });
  it("every code the migration can return has plain-language text", () => {
    const codes = new Set([...SQL.matchAll(/'error','([a-z_]+)'/g)].map((m) => m[1]));
    codes.add("manager_approval_required"); codes.add("max_snoozes");
    for (const c of codes) expect(NOTE_RPC_ERROR_TEXT[c], c).toBeTruthy();
  });
  it("error text falls back to the raw message for unknown errors", () => {
    expect(noteRpcErrorText(new Error("not_authorized"))).toBe(NOTE_RPC_ERROR_TEXT.not_authorized);
    expect(noteRpcErrorText(new Error("boom"))).toBe("boom");
    expect(noteRpcErrorText(null)).toBe("Something went wrong.");
  });
});
