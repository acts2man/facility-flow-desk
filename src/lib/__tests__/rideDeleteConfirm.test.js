// "Delete this ride?" confirm text, and the ride delete log migration's safety properties.
// The migration is checked by reading its text (no database here); the rolled-back live proof lives in
// supabase/tests/ride_delete_log/.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  rideTimeLabel, rideDateLabel, rideResidentName, rideDeleteDetails,
  RIDE_DELETE_TITLE, RIDE_DELETE_CONFIRM_LABEL, RIDE_DELETE_KEEP_LABEL,
} from "@/lib/rideDeleteConfirm";

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIG = "supabase/migrations/20261212164000_resident_transportation_delete_log.sql";
const ROLLBACK = "supabase/rollbacks/20261212164000_rollback_resident_transportation_delete_log.sql";
// Comments are not behaviour: strip them before looking for statements.
const code = (sql) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const OWNER_FULL_NAME = ["Troy", "Johnson"].join(" ");

describe("confirm wording", () => {
  it("uses the owner's wording for the three strings", () => {
    expect(RIDE_DELETE_TITLE).toBe("Delete this ride?");
    expect(RIDE_DELETE_CONFIRM_LABEL).toBe("Delete ride");
    expect(RIDE_DELETE_KEEP_LABEL).toBe("Keep ride");
  });

  it("formats a time as a clock and falls back to what was typed", () => {
    expect(rideTimeLabel("10:00")).toBe("10:00 AM");
    expect(rideTimeLabel("13:05:00")).toBe("1:05 PM");
    expect(rideTimeLabel("00:30")).toBe("12:30 AM");
    expect(rideTimeLabel("12:00")).toBe("12:00 PM");
    expect(rideTimeLabel("")).toBe("no time set");
    expect(rideTimeLabel(null)).toBe("no time set");
    expect(rideTimeLabel("   ")).toBe("no time set");
    expect(rideTimeLabel("around noon")).toBe("around noon");
    expect(rideTimeLabel("25:00")).toBe("25:00");
  });

  it("formats a calendar date without a UTC slice", () => {
    expect(rideDateLabel("2026-12-24")).toBe("Thu, Dec 24, 2026");
    expect(rideDateLabel("2027-01-01")).toBe("Fri, Jan 1, 2027");
    expect(rideDateLabel("2026-12-24T07:00:00Z")).toBe("Thu, Dec 24, 2026");
    expect(rideDateLabel("")).toBe("no date set");
    expect(rideDateLabel(undefined)).toBe("no date set");
    expect(rideDateLabel("not a date")).toBe("no date set");
  });

  it("names the resident, with a plain fallback", () => {
    expect(rideResidentName({ first_name: "Rosa", last_name: "Lee" })).toBe("Rosa Lee");
    expect(rideResidentName({ first_name: "Rosa" })).toBe("Rosa");
    expect(rideResidentName({})).toBe("this resident");
    expect(rideResidentName(null)).toBe("this resident");
  });

  it("flags a PNI-charged ride so the dialog can say the charge goes too", () => {
    const resident = { first_name: "Rosa", last_name: "Lee" };
    expect(rideDeleteDetails({ appointment_date: "2026-12-24", appointment_time: "10:00" }, resident)).toEqual({
      title: "Delete this ride?", residentName: "Rosa Lee", dateLabel: "Thu, Dec 24, 2026", timeLabel: "10:00 AM", hasCharge: false,
    });
    expect(rideDeleteDetails({ pni_transaction_id: "x" }, resident).hasCharge).toBe(true);
  });
});

describe("ride delete log migration (text checks)", () => {
  const sql = read(MIG);
  const body = code(sql);

  it("has a rollback file at the same version that drops what the migration made", () => {
    const rb = code(read(ROLLBACK));
    expect(rb).toMatch(/drop trigger if exists trg_resident_transportation_delete_log on public\.resident_transportation;/);
    expect(rb).toMatch(/drop function if exists public\.log_resident_transportation_delete\(\);/);
    expect(rb).toMatch(/drop table if exists public\.resident_transportation_delete_log;/);
    expect(rb).toMatch(/drop function if exists public\.resident_transportation_delete_log_immutable\(\);/);
    expect(rb).toMatch(/drop function if exists public\.can_view_resident_transportation_delete_log\(\);/);
    // The rollback does not touch the task trigger or any ride row.
    expect(rb).not.toMatch(/trg_appointment_overseer_tasks/);
    expect(rb).not.toMatch(/delete from/i);
  });

  it("logs from an AFTER DELETE row trigger, so a refused delete writes nothing", () => {
    expect(body).toMatch(/create trigger trg_resident_transportation_delete_log\s+after delete on public\.resident_transportation\s+for each row/);
    expect(body).not.toMatch(/before delete on public\.resident_transportation\b/i);
  });

  it("does not change anyone's ability to delete: no policy, grant or revoke on resident_transportation", () => {
    expect(body).not.toMatch(/create policy[^;]*on public\.resident_transportation\b(?!_delete_log)/i);
    expect(body).not.toMatch(/drop policy[^;]*on public\.resident_transportation\b(?!_delete_log)/i);
    expect(body).not.toMatch(/(grant|revoke)[^;]*on (table )?public\.resident_transportation\b(?!_delete_log)/i);
    expect(body).not.toMatch(/alter table public\.resident_transportation\b(?!_delete_log)/i);
  });

  it("does not change task behaviour: it never touches the appointment task engine or the task table", () => {
    expect(body).not.toMatch(/appointment_task_/);
    expect(body).not.toMatch(/trg_appointment_overseer_tasks/);
    expect(body).not.toMatch(/\b(insert into|update|delete from)\s+public\.task\b/i);
    expect(body).not.toMatch(/overseer_rule/);
  });

  it("locks the new table: RLS on, nothing for anon / PUBLIC, one select policy, no foreign key", () => {
    expect(body).toMatch(/alter table public\.resident_transportation_delete_log enable row level security;/);
    expect(body).toMatch(/revoke all on table public\.resident_transportation_delete_log from public, anon, authenticated;/);
    const grants = body.match(/grant [^;]+ on table public\.resident_transportation_delete_log to [^;]+;/g) || [];
    expect(grants).toEqual(["grant select on table public.resident_transportation_delete_log to authenticated;"]);
    const policies = body.match(/create policy[\s\S]*?;/g) || [];
    expect(policies).toHaveLength(1);
    expect(policies[0]).toMatch(/for select to authenticated/);
    expect(policies[0]).not.toMatch(/using \(true\)/);
    expect(policies[0]).toMatch(/can_view_resident_transportation_delete_log\(\)/);
    expect(body).not.toMatch(/\breferences\b/i);
  });

  it("the read gate wraps batch_c_seat (a policy cannot call it directly) and is not callable by anon / PUBLIC", () => {
    expect(body).toMatch(/create or replace function public\.can_view_resident_transportation_delete_log\(\)[\s\S]*?security definer[\s\S]*?batch_c_seat\(array\['executive_director', 'app_manager'\], array\[\]::text\[\]\)/);
    expect(body).toMatch(/revoke all on function public\.can_view_resident_transportation_delete_log\(\) from public, anon;/);
    expect(body).toMatch(/grant execute on function public\.can_view_resident_transportation_delete_log\(\) to authenticated;/);
    // The policy must not name batch_c_seat itself: signed-in users cannot execute it.
    expect(body.match(/create policy[\s\S]*?;/)[0]).not.toMatch(/batch_c_seat/);
  });

  it("is append-only: update and delete are refused by trigger", () => {
    expect(body).toMatch(/before update or delete on public\.resident_transportation_delete_log\s+for each row execute function public\.resident_transportation_delete_log_immutable\(\)/);
    expect(body).toMatch(/errcode = '42501'/);
  });

  it("the writer is a locked-down SECURITY DEFINER function that fails closed", () => {
    const fn = body.slice(body.indexOf("create or replace function public.log_resident_transportation_delete()"));
    expect(fn).toMatch(/security definer/);
    expect(fn).toMatch(/set search_path = public, pg_temp/);
    expect(body).toMatch(/revoke all on function public\.log_resident_transportation_delete\(\) from public, anon, authenticated;/);
    // No exception handler: if the log cannot be written, the delete fails rather than going unlogged.
    expect(fn).not.toMatch(/exception\s+when/i);
  });

  it("attributes through effective_actor_uuid and uses 'System' when nobody is signed in", () => {
    expect(body).toMatch(/public\.effective_actor_uuid\(auth\.uid\(\)\)/);
    expect(body).toMatch(/v_by_name := 'System'/);
    expect(body).not.toMatch(/auth\.email\(\)|request\.jwt\.claims/);
  });

  it("stores who / when / which ride / which home / which resident, and no clinical free text", () => {
    const insert = body.match(/insert into public\.resident_transportation_delete_log[\s\S]*?\);/)[0];
    for (const col of ["deleted_by", "deleted_by_name", "ride_id", "resident_id", "resident_name", "facility_id", "home_label", "appointment_date", "appointment_time", "ride_status"]) {
      expect(insert).toContain(col);
    }
    for (const col of ["purpose", "destination", "notes", "pcp_appointment_note", "who_pays", "driver"]) {
      expect(insert).not.toContain(col);
    }
    expect(body).toMatch(/deleted_at\s+timestamptz not null default now\(\)/);
  });

  it("derives the home from the ACTIVE assignment chain, never resident.assigned_facility_id", () => {
    expect(body).toMatch(/join public\.bed\s+b\s+on b\.id\s+= a\.bed_id/);
    expect(body).toMatch(/join public\.room rm on rm\.id = b\.room_id/);
    expect(body).toMatch(/a\.status = 'active'/);
    expect(body).not.toMatch(/assigned_facility_id/);
  });

  it("never writes the owner's full name anywhere in what this change adds", () => {
    for (const f of [MIG, ROLLBACK, "src/lib/rideDeleteConfirm.js", "src/components/residents/DeleteRideDialog.jsx", "supabase/tests/ride_delete_log/01_live_rolled_back_proof.sql.in"]) {
      expect(read(f).toLowerCase()).not.toContain(OWNER_FULL_NAME.toLowerCase());
    }
  });
});

describe("TransportationTab wiring (source)", () => {
  const tab = read("src/components/residents/TransportationTab.jsx");

  it("the trash icon only opens the confirm; the delete call sits inside onConfirm", () => {
    const calls = tab.match(/deleteMutation\.mutate\(/g) || [];
    expect(calls).toHaveLength(1);
    expect(tab).toMatch(/onConfirm=\{\(ride\) => deleteMutation\.mutate\(ride\.id\)\}/);
    expect(tab).toMatch(/onClick=\{\(\) => setRideToDelete\(appt\)\}/);
  });

  it("the old window.confirm for PNI-charged rides is gone (the dialog says it instead)", () => {
    expect(tab).not.toMatch(/window\.confirm/);
  });

  it("does not remove or add a role check on delete: the button still sits behind canManageTransportation", () => {
    const i = tab.indexOf('aria-label="Delete this ride"');
    const before = tab.slice(Math.max(0, i - 2500), i);
    expect(before).toMatch(/\{canManageTransportation && \(/);
  });
});
