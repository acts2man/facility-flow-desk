// The adapter's delete(id) used to report success for a delete that Postgres
// row security had BLOCKED.
//
// Why that happened: row security does not reject a delete, it makes the row
// stop matching. Zero rows affected is not an error in SQL, so PostgREST
// returned no error, the adapter returned { success: true }, the UI toasted
// "Deleted", and the row came back on the next refetch. update() has always
// appended .select().single() and so has always failed loudly; delete() had no
// .select() at all and could not tell the difference.
//
// The fix is the one question that separates the two cases that look identical
// at the wire: nothing came back, so is the row still there?
//   still there -> the database refused it            -> DeleteBlockedError
//   gone        -> nothing is in the way any more     -> { success: true, alreadyGone: true }
//
// These tests drive the adapter through a stand-in client that behaves the way
// Postgres behaves, including the silent refusal.
import { describe, it, expect, vi, beforeEach } from "vitest";
import makeSupabaseEntities, { DeleteBlockedError, humanEntityLabel } from "@/api/supabaseEntities";

// residentCleanup.js (the bulk caller covered at the bottom) imports the shared
// client. Hand it entities built on the stand-in instead, via a live getter so
// each test can swap the store underneath it.
const holder = vi.hoisted(() => ({ entities: null }));
vi.mock("@/api/base44Client", () => ({
  base44: {
    get entities() {
      return holder.entities;
    },
  },
}));

/**
 * A Supabase client stand-in. The only behaviour that matters here is the
 * behaviour the bug came from:
 *   - a permitted delete removes the row AND returns it;
 *   - a REFUSED delete removes nothing, returns ZERO rows, and reports NO
 *     error (this is the silent failure);
 *   - a delete of a row that is not there returns zero rows and no error too,
 *     which is why the adapter cannot tell them apart from the delete alone.
 * It also logs every query, so a test can prove the extra read happens ONLY
 * when nothing came back.
 */
function makeFakeClient({ initial = {}, blockDelete = () => false, breakReads = false } = {}) {
  const tables = {};
  for (const [name, rows] of Object.entries(initial)) tables[name] = rows.map((r) => ({ ...r }));
  const log = [];

  function from(table) {
    const state = { mode: null, eq: {} };
    const rowsOf = () => (tables[table] ||= []);
    const matches = (row) => Object.entries(state.eq).every(([k, v]) => row[k] === v);

    function execDelete() {
      log.push({ op: "delete", table, eq: { ...state.eq } });
      const hits = rowsOf().filter(matches);
      if (hits.length === 0) return { data: [], error: null };
      if (blockDelete({ table, eq: { ...state.eq } })) {
        // Row security: the row stops matching, so zero rows are affected and
        // Postgres reports plain success. Nothing is removed.
        return { data: [], error: null };
      }
      tables[table] = rowsOf().filter((r) => !matches(r));
      return { data: hits.map((r) => ({ id: r.id })), error: null };
    }

    function execSelect() {
      log.push({ op: "select", table, eq: { ...state.eq } });
      if (breakReads) return { data: null, error: { message: "network reset" } };
      return { data: rowsOf().filter(matches).map((r) => ({ ...r })), error: null };
    }

    function execUpdate() {
      log.push({ op: "update", table, eq: { ...state.eq } });
      const hits = rowsOf().filter(matches);
      for (const row of hits) Object.assign(row, state.patch);
      return { data: hits.map((r) => ({ ...r })), error: null };
    }

    let ran;
    const run = () => {
      if (!ran) {
        ran = state.mode === "delete" ? execDelete() : state.mode === "update" ? execUpdate() : execSelect();
      }
      return ran;
    };
    const firstRow = () => {
      const r = run();
      return r.error ? r : { data: r.data?.[0] ?? null, error: null };
    };

    const builder = {
      delete() {
        state.mode = "delete";
        return builder;
      },
      update(patch) {
        state.mode = "update";
        state.patch = patch;
        return builder;
      },
      insert() {
        throw new Error("insert is not part of these tests");
      },
      // On a delete chain .select() is the returning clause, so it must not
      // turn the statement into a read.
      select() {
        if (state.mode === null) state.mode = "select";
        return builder;
      },
      eq(col, val) {
        state.eq[col] = val;
        return builder;
      },
      is(col, val) {
        state.eq[col] = val;
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      range: () => builder,
      maybeSingle: () => Promise.resolve(firstRow()),
      single: () => Promise.resolve(firstRow()),
      then: (ok, bad) => Promise.resolve(run()).then(ok, bad),
    };
    return builder;
  }

  return { client: { from }, tables, log };
}

const rowsLeft = (fake, table) => (fake.tables[table] || []).map((r) => r.id);
const queryOps = (fake) => fake.log.map((e) => e.op);

beforeEach(() => {
  holder.entities = null;
});

describe("adapter delete(): a delete the database allows", () => {
  it("removes the row and reports plain success", async () => {
    const fake = makeFakeClient({ initial: { vendor_rule: [{ id: "vr1" }, { id: "vr2" }] } });
    const entities = makeSupabaseEntities(fake.client);

    const result = await entities.VendorRule.delete("vr1");

    expect(result).toEqual({ success: true });
    expect(rowsLeft(fake, "vendor_rule")).toEqual(["vr2"]);
  });

  it("costs no extra query on the happy path", async () => {
    const fake = makeFakeClient({ initial: { vendor_rule: [{ id: "vr1" }] } });
    const entities = makeSupabaseEntities(fake.client);

    await entities.VendorRule.delete("vr1");

    // One statement only: the confirming read is for the zero-row case.
    expect(queryOps(fake)).toEqual(["delete"]);
  });
});

describe("adapter delete(): a delete row security BLOCKS", () => {
  // The regression itself. The stand-in reproduces the exact wire result:
  // zero rows, no error, row untouched.
  const blocked = () =>
    makeFakeClient({
      initial: { billing_profile: [{ id: "bp1", resident_id: "r1" }] },
      blockDelete: ({ table }) => table === "billing_profile",
    });

  it("throws instead of reporting success", async () => {
    const fake = blocked();
    const entities = makeSupabaseEntities(fake.client);

    await expect(entities.BillingProfile.delete("bp1")).rejects.toThrow(DeleteBlockedError);
  });

  it("leaves the row exactly where it was", async () => {
    const fake = blocked();
    const entities = makeSupabaseEntities(fake.client);

    await expect(entities.BillingProfile.delete("bp1")).rejects.toThrow();

    expect(rowsLeft(fake, "billing_profile")).toEqual(["bp1"]);
  });

  it("carries a message a care-home user can act on, with no jargon", async () => {
    const fake = blocked();
    const entities = makeSupabaseEntities(fake.client);

    const err = await entities.BillingProfile.delete("bp1").catch((e) => e);

    // Every delete call site toasts err.message, so the message IS the UI.
    expect(err.message).toContain("billing profile");
    expect(err.message).toContain("was not deleted");
    expect(err.message).toContain("Nothing was changed");
    expect(err.message).not.toMatch(/RLS|row.level|policy|PostgREST|42501|undefined/i);
  });

  it("is identifiable by code, and says which record it was", async () => {
    const fake = blocked();
    const entities = makeSupabaseEntities(fake.client);

    const err = await entities.BillingProfile.delete("bp1").catch((e) => e);

    expect(err.code).toBe("DELETE_BLOCKED");
    expect(err.name).toBe("DeleteBlockedError");
    expect(err.table).toBe("billing_profile");
    expect(err.recordId).toBe("bp1");
    expect(err.confirmed).toBe(true);
  });

  it("reaches that answer by re-reading the row, and only then", async () => {
    const fake = blocked();
    const entities = makeSupabaseEntities(fake.client);

    await entities.BillingProfile.delete("bp1").catch(() => {});

    expect(queryOps(fake)).toEqual(["delete", "select"]);
  });

  it("does not claim the row survived when the confirming read itself failed", async () => {
    // Neither outcome is proven here, so the adapter must not report success —
    // but it must also not state as fact that nothing was deleted.
    const fake = makeFakeClient({
      initial: { billing_profile: [{ id: "bp1" }] },
      blockDelete: () => true,
      breakReads: true,
    });
    const entities = makeSupabaseEntities(fake.client);

    const err = await entities.BillingProfile.delete("bp1").catch((e) => e);

    expect(err).toBeInstanceOf(DeleteBlockedError);
    expect(err.confirmed).toBe(false);
    expect(err.message).toContain("may not have been deleted");
    expect(err.message).toContain("Refresh");
  });
});

describe("adapter delete(): a row that was already gone", () => {
  // The case the error-tolerant callers depend on: a retry, a cascade, or a
  // second browser tab got there first. Nothing is in the way, so nothing is
  // wrong, and the user must NOT see an error for it.
  it("reports success and says the row was already gone", async () => {
    const fake = makeFakeClient({ initial: { vendor_rule: [] } });
    const entities = makeSupabaseEntities(fake.client);

    const result = await entities.VendorRule.delete("vanished");

    expect(result).toEqual({ success: true, alreadyGone: true });
  });

  it("does not throw", async () => {
    const fake = makeFakeClient({ initial: { assignment: [] } });
    const entities = makeSupabaseEntities(fake.client);

    await expect(entities.Assignment.delete("gone")).resolves.toMatchObject({ success: true });
  });

  it("deleting the same row twice succeeds both times", async () => {
    const fake = makeFakeClient({ initial: { vendor_rule: [{ id: "vr1" }] } });
    const entities = makeSupabaseEntities(fake.client);

    await expect(entities.VendorRule.delete("vr1")).resolves.toEqual({ success: true });
    await expect(entities.VendorRule.delete("vr1")).resolves.toEqual({
      success: true,
      alreadyGone: true,
    });
  });
});

describe("adapter delete(): a real error is still a real error", () => {
  it("re-throws a genuine database error untouched", async () => {
    const boom = { message: "deadlock detected", code: "40P01" };
    const client = {
      from: () => {
        const b = {
          delete: () => b,
          eq: () => b,
          select: () => b,
          then: (ok, bad) => Promise.resolve({ data: null, error: boom }).then(ok, bad),
        };
        return b;
      },
    };
    const entities = makeSupabaseEntities(client);

    await expect(entities.VendorRule.delete("vr1")).rejects.toEqual(boom);
  });
});

describe("one bulk caller: residentCleanup's cascade", () => {
  // src/lib/residentCleanup.js deletes an assignment, then every billing
  // profile, then the resident, then the source lead. Its own header documents
  // the steps as "safe to re-run — already-deleted rows are simply skipped on
  // the next pass", so it is the caller that most depends on an already-gone
  // row NOT being an error. It also re-throws, so if the adapter got this wrong
  // a retry would fail at step (b) with a false alarm.
  const store = () => ({
    bed: [{ id: "bed1", status: "occupied" }],
    assignment: [{ id: "as1", bed_id: "bed1", resident_id: "res1", status: "active" }],
    billing_profile: [{ id: "bp1", resident_id: "res1" }, { id: "bp2", resident_id: "res1" }],
    resident: [{ id: "res1", first_name: "Test", last_name: "Resident" }],
    lead: [{ id: "ld1", converted_resident_id: "res1" }],
  });
  const target = { resident: { id: "res1" }, assignment: { id: "as1", bed_id: "bed1" } };

  async function runCascade(fake) {
    holder.entities = makeSupabaseEntities(fake.client);
    const { deletePendingActivationResident } = await import("@/lib/residentCleanup");
    return deletePendingActivationResident(target);
  }

  it("clears every row on the first pass", async () => {
    const fake = makeFakeClient({ initial: store() });

    await expect(runCascade(fake)).resolves.toBeUndefined();

    expect(rowsLeft(fake, "assignment")).toEqual([]);
    expect(rowsLeft(fake, "billing_profile")).toEqual([]);
    expect(rowsLeft(fake, "resident")).toEqual([]);
    expect(rowsLeft(fake, "lead")).toEqual([]);
  });

  it("can be re-run over already-deleted rows without an error", async () => {
    // Everything the cascade would delete is already gone — a retry after a
    // half-finished first pass. This must stay quiet.
    const fake = makeFakeClient({ initial: { bed: [{ id: "bed1", status: "occupied" }] } });

    await expect(runCascade(fake)).resolves.toBeUndefined();
  });

  it("still reports the step that was blocked, naming it in plain words", async () => {
    const fake = makeFakeClient({
      initial: store(),
      blockDelete: ({ table }) => table === "assignment",
    });

    await expect(runCascade(fake)).rejects.toThrow(/Failed to remove the bed assignment/);

    // And the blocked row is untouched, so a retry has something to retry.
    expect(rowsLeft(fake, "assignment")).toEqual(["as1"]);
  });

  it("a blocked resident delete does not silently leave the resident behind", async () => {
    const fake = makeFakeClient({
      initial: store(),
      blockDelete: ({ table }) => table === "resident",
    });

    await expect(runCascade(fake)).rejects.toThrow(/Failed to delete the resident/);

    expect(rowsLeft(fake, "resident")).toEqual(["res1"]);
  });
});

describe("humanEntityLabel", () => {
  it("turns an entity name into words a user reads", () => {
    expect(humanEntityLabel("BillingProfile")).toBe("billing profile");
    expect(humanEntityLabel("ResidentHoldEvent")).toBe("resident hold event");
  });

  it("leaves an acronym alone", () => {
    expect(humanEntityLabel("LLC")).toBe("LLC");
  });

  it("falls back to a safe word rather than printing undefined", () => {
    expect(humanEntityLabel(undefined)).toBe("record");
    expect(humanEntityLabel("")).toBe("record");
  });
});
