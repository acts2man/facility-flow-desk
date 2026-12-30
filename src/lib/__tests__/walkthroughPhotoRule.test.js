// The photo rule on the client: the SAME matrix the database proof runs (supabase/tests/walkthrough_photo_rule).
//   'required'            a photo is needed on every answer EXCEPT N/A (owner decision 2026-12-11: N/A with no photo is allowed; before
//                         that decision this screen blocked N/A while the server did not - see walkthroughPhotoServerParity.test.js).
//   'required_if_problem' a photo is needed ONLY while the answer is Needs attention or Not met.
//   'optional'            never blocks.
// Also pinned here: the camera button's label, that a problem answer turned to Met lifts the requirement and keeps the
// photos already taken, and that the migration's SQL says the same thing as this file.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  PHOTO_OPTIONAL, PHOTO_REQUIRED, PHOTO_REQUIRED_IF_PROBLEM, PHOTO_ALWAYS, PHOTO_REQUIREMENTS, PROBLEM_STATUSES,
  PHOTO_BLOCKER_MESSAGE, photoRequired, photoMissing, photoButtonLabel, itemBlocker, rowBlocker, firstBlocker,
  missingRequiredPhoto, addBlankRow, changeRow, answerRow, commitName,
} from "@/lib/walkthroughAnswers";

const STATUSES = ["met", "needs_attention", "not_met", "na"];
const item = (req, extra = {}) => ({ id: "i1", photo_requirement: req, ...extra });
const ans = (status, photos = []) => ({ status, photo_paths: photos });

// What each setting does, per status, with and without a photo. `true` = blocked.
// 'required' is the column the server function already produces: every answer but N/A. (CHANGED 2026-12-11: na was `true` here,
// the one screen/server disagreement; the three problem answers and Met still block.)
const MATRIX = {
  [PHOTO_OPTIONAL]:            { met: false, needs_attention: false, not_met: false, na: false },
  [PHOTO_REQUIRED]:            { met: true,  needs_attention: true,  not_met: true,  na: false },
  [PHOTO_REQUIRED_IF_PROBLEM]: { met: false, needs_attention: true,  not_met: true,  na: false },
  // 2026-12-29 owner rule: the main photo of the front / back of the home, "no matter what, met or not met" (N/A too).
  [PHOTO_ALWAYS]:              { met: true,  needs_attention: true,  not_met: true,  na: true },
};

describe("photoRequired / photoMissing: the whole matrix", () => {
  it("has a row for every allowed value and no other", () => {
    expect(PHOTO_REQUIREMENTS).toEqual([PHOTO_OPTIONAL, PHOTO_REQUIRED, PHOTO_REQUIRED_IF_PROBLEM, PHOTO_ALWAYS]);
    expect(Object.keys(MATRIX).sort()).toEqual([...PHOTO_REQUIREMENTS].sort());
    expect(PROBLEM_STATUSES).toEqual(["needs_attention", "not_met"]);
  });
  for (const req of PHOTO_REQUIREMENTS) {
    for (const status of STATUSES) {
      const expected = MATRIX[req][status];
      it(`${req} + ${status} + no photo -> ${expected ? "BLOCKED" : "allowed"}`, () => {
        expect(photoMissing(item(req), ans(status))).toBe(expected);
        expect(photoRequired(item(req), ans(status))).toBe(expected);
      });
      it(`${req} + ${status} + a photo -> allowed`, () => {
        expect(photoMissing(item(req), ans(status, ["w/a.jpg"]))).toBe(false);
      });
    }
  }
  it("an unknown or missing value never blocks (fails open on screen; the database CHECK is what keeps the column clean)", () => {
    expect(photoMissing(item(undefined), ans("not_met"))).toBe(false);
    expect(photoMissing(item("something_else"), ans("not_met"))).toBe(false);
    expect(photoMissing(undefined, ans("not_met"))).toBe(false);
  });
});

describe("itemBlocker", () => {
  for (const req of PHOTO_REQUIREMENTS) {
    for (const status of STATUSES) {
      it(`${req} + ${status}: the blocker agrees with the matrix`, () => {
        const b = itemBlocker(item(req), ans(status));
        if (MATRIX[req][status]) expect(b).toBe(PHOTO_BLOCKER_MESSAGE);
        else expect(b).toBeNull();
        expect(itemBlocker(item(req), ans(status, ["p"]))).toBeNull();
      });
    }
  }
  it("an item with no answer yet never shows the blocker (unchanged)", () => {
    for (const req of PHOTO_REQUIREMENTS) expect(itemBlocker(item(req), {})).toBeNull();
  });
  it("the photo rule still comes before the maintenance-route pick", () => {
    const maint = item(PHOTO_REQUIRED_IF_PROBLEM, { category: "maintenance" });
    expect(itemBlocker(maint, ans("not_met"))).toBe(PHOTO_BLOCKER_MESSAGE);
    expect(itemBlocker(maint, ans("not_met", ["p"]))).not.toBe(PHOTO_BLOCKER_MESSAGE);
  });
  it("firstBlocker finds the item", () => {
    expect(firstBlocker([item(PHOTO_REQUIRED_IF_PROBLEM)], { i1: ans("needs_attention") }).item.id).toBe("i1");
    expect(firstBlocker([item(PHOTO_REQUIRED_IF_PROBLEM)], { i1: ans("met") })).toBeNull();
  });
});

describe("changing the answer away from a problem lifts the requirement and keeps the photos", () => {
  it("not_met -> met stops blocking", () => {
    const it0 = item(PHOTO_REQUIRED_IF_PROBLEM);
    expect(itemBlocker(it0, ans("not_met"))).toBe(PHOTO_BLOCKER_MESSAGE);
    expect(itemBlocker(it0, ans("met"))).toBeNull();
  });
  it("a photo already taken is still there after the answer changes to Met", () => {
    const answered = { ...ans("not_met", ["w/one.jpg"]) };
    const later = { ...answered, status: "met" };
    expect(later.photo_paths).toEqual(["w/one.jpg"]);
    expect(itemBlocker(item(PHOTO_REQUIRED_IF_PROBLEM), later)).toBeNull();
  });
});

describe("the camera button's label", () => {
  it('reads "(required)" only when a photo is needed for the answer on screen', () => {
    expect(photoButtonLabel(item(PHOTO_REQUIRED), {})).toBe("Take photo (required)");
    expect(photoButtonLabel(item(PHOTO_REQUIRED), ans("met"))).toBe("Take photo (required)");
    expect(photoButtonLabel(item(PHOTO_REQUIRED), ans("na"))).toBe("Take photo (optional)"); // CHANGED 2026-12-11: was "(required)"
    expect(photoButtonLabel(item(PHOTO_REQUIRED_IF_PROBLEM), {})).toBe("Take photo (optional)");
    expect(photoButtonLabel(item(PHOTO_REQUIRED_IF_PROBLEM), ans("met"))).toBe("Take photo (optional)");
    expect(photoButtonLabel(item(PHOTO_REQUIRED_IF_PROBLEM), ans("na"))).toBe("Take photo (optional)");
    expect(photoButtonLabel(item(PHOTO_REQUIRED_IF_PROBLEM), ans("needs_attention"))).toBe("Take photo (required)");
    expect(photoButtonLabel(item(PHOTO_REQUIRED_IF_PROBLEM), ans("not_met"))).toBe("Take photo (required)");
    expect(photoButtonLabel(item(PHOTO_OPTIONAL), ans("not_met"))).toBe("Take photo (optional)");
  });
});

describe("missingRequiredPhoto", () => {
  it("lists a 'required' item that nobody answered, and never an untouched 'required_if_problem' one", () => {
    const req = item(PHOTO_REQUIRED);
    const ifp = { ...item(PHOTO_REQUIRED_IF_PROBLEM), id: "i2" };
    expect(missingRequiredPhoto([req, ifp], {}).map((x) => x.id)).toEqual(["i1"]);
    expect(missingRequiredPhoto([req, ifp], { i2: ans("met") }).map((x) => x.id)).toEqual(["i1"]);
    expect(missingRequiredPhoto([req, ifp], { i2: ans("not_met") }).map((x) => x.id)).toEqual(["i1", "i2"]);
    expect(missingRequiredPhoto([req, ifp], { i1: ans("met", ["p"]), i2: ans("not_met", ["p"]) })).toEqual([]);
  });
});

describe("one person row at a time (per_resident items)", () => {
  const PERSON = item(PHOTO_REQUIRED_IF_PROBLEM, { id: "r1", per_resident: true });
  const row = (status, photos = []) => {
    const a = addBlankRow({}, "r1");
    let m = changeRow(a.map, a.key, { resident_label: "Mary" });
    m = commitName(m, a.key).map;
    m = answerRow(m, a.key, { status, photo_paths: photos }).map;
    return { map: m, key: a.key };
  };
  it("Not met on one person needs that person's photo; Met does not", () => {
    const bad = row("not_met");
    expect(firstBlocker([PERSON], bad.map).message).toBe(PHOTO_BLOCKER_MESSAGE);
    const ok = row("met");
    expect(firstBlocker([PERSON], ok.map)).toBeNull();
    const fixed = row("not_met", ["w/a.jpg"]);
    expect(firstBlocker([PERSON], fixed.map)).toBeNull();
  });
  it("rowBlocker alone follows the matrix", () => {
    for (const status of STATUSES) {
      const r = { key: "k", status, resident_label: "Mary", photo_paths: [] };
      const b = rowBlocker(PERSON, r, [r]);
      if (MATRIX[PHOTO_REQUIRED_IF_PROBLEM][status]) expect(b).toBe(PHOTO_BLOCKER_MESSAGE);
      else expect(b).toBeNull();
    }
  });
});

// ── the migration says the same thing ────────────────────────────────────────────────────────────────────────────────
const ROOT = join(process.cwd());
const MIG = join(ROOT, "supabase", "migrations");
const ROLL = join(ROOT, "supabase", "rollbacks");
const one = (dir, part) => {
  const f = readdirSync(dir).filter((n) => n.includes(part));
  expect(f.length, `exactly one *${part}* in ${dir}`).toBe(1);
  return readFileSync(join(dir, f[0]), "utf8");
};

describe("the migration and the rollback", () => {
  const sql = one(MIG, "walkthrough_photo_required_if_problem");
  it("widens the CHECK to exactly the three values this file knows", () => {
    expect(sql).toMatch(/check \(photo_requirement in \('optional', 'required', 'required_if_problem'\)\)/);
  });
  it("the server condition keeps 'required' as it is and adds the problem test for the third value", () => {
    expect(sql).toMatch(/i\.photo_requirement = 'required'\s*\n\s*or \(i\.photo_requirement = 'required_if_problem' and a\.status in \('needs_attention', 'not_met'\)\)/);
    expect(sql).toMatch(/a\.status <> 'na' and cardinality\(a\.photo_paths\) = 0/);
    expect(sql).toMatch(/A photo is required on one of the items you answered\./);
  });
  it("the function body is live's, with the photo condition as the ONLY difference", () => {
    // Substituting the new condition back out must give the body that is live today, byte for byte.
    const body = sql.slice(sql.indexOf("as $$", sql.indexOf("create or replace function public.walkthrough_submit")) + 5, sql.lastIndexOf("$$;"));
    const liveBlock = "  if exists (select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id\n"
      + "             where a.walkthrough_id = w.id and i.photo_requirement = 'required' and a.status <> 'na' and cardinality(a.photo_paths) = 0) then\n"
      + "    return jsonb_build_object('ok', false, 'error', 'A photo is required on one of the items you answered.');\n  end if;\n";
    const newBlockStart = body.indexOf("  -- The photo rule.");
    const newBlockEnd = body.indexOf("  end if;\n", body.indexOf("A photo is required on one of the items you answered")) + "  end if;\n".length;
    expect(newBlockStart).toBeGreaterThan(0);
    const restored = body.slice(0, newBlockStart) + liveBlock + body.slice(newBlockEnd);
    expect(createHash("md5").update(restored).digest("hex")).toBe("b2a232600c882c1702ebab2a41d1bfe5");
    expect(restored.length).toBe(10831);
  });
  it("outside the function body it touches nothing but the one CHECK and the grants", () => {
    const head = sql.slice(0, sql.indexOf("create or replace function public.walkthrough_submit"));
    const tail = sql.slice(sql.lastIndexOf("$$;"));
    const bare = (head + tail).replace(/^--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
    expect(bare).not.toMatch(/\b(insert\s+into|update\s+|delete\s+from|truncate|drop\s+table|drop\s+column|create\s+(table|policy|trigger|view))\b/i);
    expect(bare.match(/alter table/gi)?.length).toBe(2);              // drop constraint, add constraint
    expect(bare).toMatch(/public\.walkthrough_item drop constraint if exists/);
    for (const t of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "timecard", "resident"]) {
      expect(bare.toLowerCase(), t).not.toContain(t);
    }
  });
  it("it keeps the definer grants (the definer-grants guard needs them)", () => {
    expect(sql).toMatch(/revoke all on function public\.walkthrough_submit\(uuid\) from public, anon;/);
    expect(sql).toMatch(/grant execute on function public\.walkthrough_submit\(uuid\) to authenticated, service_role;/);
  });
  it("it replaces only walkthrough_submit", () => {
    const created = [...sql.matchAll(/create or replace function (public\.[a-z_]+)/g)].map((m) => m[1]);
    expect(created).toEqual(["public.walkthrough_submit"]);
  });
  it("the rollback narrows the CHECK back and refuses while a row still holds the new value", () => {
    const rb = one(ROLL, "rollback_walkthrough_photo_required_if_problem");
    expect(rb).toMatch(/check \(photo_requirement in \('optional', 'required'\)\)/);
    expect(rb).toMatch(/Rollback refused/);
    expect(rb).toMatch(/i\.photo_requirement = 'required' and a\.status <> 'na'/);
  });
});
