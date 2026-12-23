// Billing Contacts Directory — "which residents bill to this contact".
//
// The fixture mirrors live data read on 2026-11-21 (the 8 CEPS payee service
// entries and their 29 active residents), so the expected counts in this file
// are the live counts, not invented ones.
import { describe, it, expect } from "vitest";
import {
  CSV_HEADERS,
  NO_HOME,
  buildResidentsByContact,
  contactListText,
  csvRowsForAllPayeeServices,
  csvRowsForContact,
  homeName,
  homesByContact,
  homesByContactText,
  homesLine,
  statusLabel,
  visibleRows,
} from "@/lib/billingContactResidents";

// ── Fixture ────────────────────────────────────────────────────────────────
// Live CEPS entries, with each resident's real last name and home.
const CEPS = [
  ["c1", "CEPS-1 (Last name Letters M-N PP&VA): POC Shayla", [
    ["Umber2", "Res147", "f_legacy_lane"],
    ["Blake1", "Res154", "f_legacy_lane_iii"],
    ["Lane", "Res160", "f_abounding_iii"],
    ["Kerry6", "Res163", "f_villa_natomas"],
  ]],
  ["c2", "CEPS-2 (Last name Letters W-Z): POC TBD", [
    ["Frankie", "Res253", "f_abounding_ii"],
    ["Gale4", "Res254", "f_sac_senior_ii"],
    ["Morgan3", "Res256", "f_vita_bella_iii"],
  ]],
  ["c3", "CEPS-3 (Last name Letters A-B): POC Madeline", [
    ["Ellis2", "Res014", "f_vita_bella_iii"],
  ]],
  ["c4", "CEPS-4 (Last name Letters O-R Minors): POC Ethan", [
    ["Gale5", "Res171", "f_legacy_lane"],
    ["Avery8", "Res178", "f_abounding_iii"],
    ["Wren", "Res179", "f_vita_bella_iii"],
    ["Taylor2", "Res183", "f_golden_heritage_iii"],
    ["Zion3", "Res184", "f_golden_heritage_iii"],
    ["Harper2", "Res193", "f_legacy_lane_iii"],
    ["Parker6", "Res205", "f_loving_legacy"],
    ["Dana3", "Res208", "f_vita_bella_iii"],
  ]],
  ["c6", "CEPS-6 (Last name Letters F-Hi): POC Maria", [
    ["Ellis1", "Res068", "f_villa_natomas"],
    ["Quinn1", "Res077", "f_legacy_senior"],
    ["Frankie4", "Res082", "f_abounding"],
    ["Umber", "Res083", "f_legacy_lane_iii"],
    ["Lane5", "Res098", "f_golden_legacy"],
    ["Reese1", "Res106", "f_abounding_ii"],
  ]],
  ["c7", "CEPS-7 (Last name Letters C-E): POC Jennifer", [
    ["Yael4", "Res027", "f_vita_bella_iii"],
  ]],
  ["c8", "CEPS-8 (Last name Letters Ho-L): POC Sydnie", [
    ["Sawyer2", "Res117", "f_legacy_senior_iii"],
    ["Sawyer8", "Res120", "f_abounding"],
    ["Sawyer1", "Res122", "f_love_serenity_ii"],
    ["Dana4", "Res126", "f_golden_heritage_ii"],
  ]],
  ["c9", "CEPS-9 (Last name Letters S-V): POC Leticia", [
    ["Noel1", "Res226", "f_legacy_lane_iii"],
    ["Parker8", "Res241", "f_abounding"],
  ]],
];

const HOMES = {
  f_abounding: "Abounding Peace Elderly Care",
  f_abounding_ii: "Abounding Peace Elderly Care II",
  f_abounding_iii: "Abounding Peace III Elderly Care",
  f_golden_heritage_ii: "Golden Heritage Senior Care II",
  f_golden_heritage_iii: "Golden Heritage Senior Care III",
  f_golden_legacy: "Golden Legacy Elderly Care",
  f_legacy_lane: "Legacy Lane Senior Living",
  f_legacy_lane_iii: "Legacy Lane Senior Living III",
  f_legacy_senior: "Legacy Senior Care",
  f_legacy_senior_iii: "Legacy Senior Care III",
  f_love_serenity_ii: "Love and Serenity II",
  f_loving_legacy: "Loving Legacy Senior Care",
  f_sac_senior_ii: "Sacramento Senior Living II",
  f_villa_natomas: "Villa Natomas Elderly Care",
  f_vita_bella_iii: "Vita Bella Elderly Care III",
};

// display_name is facility.name with the UI-only "#NN " prefix stripped.
const facilities = Object.entries(HOMES).map(([id, display_name], i) => ({
  id,
  name: `#${i + 1} ${display_name}`,
  display_name,
  home_number: String(i + 1),
}));

const contacts = [
  ...CEPS.map(([id, name]) => ({ id, name, type: "payee_service", status: "active" })),
  // Live has TWO rows named "Jim Res160 (conservator)": a payee_service with one
  // resident, and an "other" with none. Same name, different id — the reason
  // this feature keys on billing_contact_id and not billing_contact_name.
  { id: "jm_payee", name: "Jim Res160 (conservator)", type: "payee_service", status: "active" },
  { id: "jm_other", name: "Jim Res160 (conservator)", type: "other", status: "active" },
  { id: "sam", name: "Sam", type: "payee_service", status: "active" },
  { id: "ils", name: "ILS", type: "other", status: "active" },
];

const residents = [];
const billingProfiles = [];
let seq = 0;
for (const [contactId, , people] of CEPS) {
  for (const [first, last, facility] of people) {
    const id = `r${++seq}`;
    residents.push({ id, first_name: first, last_name: last, status: "active", assigned_facility_id: facility });
    billingProfiles.push({ id: `p${seq}`, resident_id: id, billing_contact_id: contactId, status: "active" });
  }
}
// Jim Res160's one resident, Sam's two, and ILS's single deceased resident.
residents.push(
  { id: "r_res052", first_name: "Sawyer8", last_name: "Res052", status: "active", assigned_facility_id: "f_loving_legacy" },
  { id: "r_res046", first_name: "Sawyer4", last_name: "Res046", status: "active", assigned_facility_id: "f_legacy_lane" },
  { id: "r_res022", first_name: "Sawyer8", last_name: "Res022", status: "active", assigned_facility_id: "f_loving_legacy" },
  { id: "r_res155", first_name: "Zion2", last_name: "Res155", status: "deceased", assigned_facility_id: "f_loving_legacy" },
);
billingProfiles.push(
  { id: "p_res052", resident_id: "r_res052", billing_contact_id: "jm_payee", status: "active" },
  { id: "p_res046", resident_id: "r_res046", billing_contact_id: "sam", status: "active" },
  { id: "p_res022", resident_id: "r_res022", billing_contact_id: "sam", status: "active" },
  { id: "p_res155", resident_id: "r_res155", billing_contact_id: "ils", status: "active" },
);

const index = () => buildResidentsByContact({ billingProfiles, residents, facilities });
const active = (cid) => visibleRows(index()[cid], false);
const lastNames = (rows) => rows.map(r => r.lastName);

// ── Counts, against live ───────────────────────────────────────────────────
describe("active residents per CEPS contact (live counts, 2026-11-21)", () => {
  const expected = {
    c1: ["Res147", "Res154", "Res160", "Res163"],
    c2: ["Res253", "Res254", "Res256"],
    c3: ["Res014"],
    c4: ["Res171", "Res178", "Res179", "Res183", "Res184", "Res193", "Res205", "Res208"],
    c6: ["Res068", "Res077", "Res082", "Res083", "Res098", "Res106"],
    c7: ["Res027"],
    c8: ["Res117", "Res120", "Res122", "Res126"],
    c9: ["Res226", "Res241"],
  };

  for (const [cid, names] of Object.entries(expected)) {
    it(`${cid} has ${names.length}: ${names.join(", ")}`, () => {
      expect(lastNames(active(cid))).toEqual(names);
    });
  }

  it("29 active residents across the 8 CEPS contacts", () => {
    const total = Object.keys(expected).reduce((n, cid) => n + active(cid).length, 0);
    expect(total).toBe(29);
  });

  it("Sam has 2 and the payee service Jim Res160 has 1", () => {
    expect(active("sam").length).toBe(2);
    expect(active("jm_payee").length).toBe(1);
  });

  it("a contact with no links is an empty list, not an error", () => {
    expect(index().jm_other).toBeUndefined();
    expect(active("jm_other")).toEqual([]);
    expect(visibleRows(undefined, false)).toEqual([]);
    expect(homesLine(active("jm_other"))).toBe("");
    expect(csvRowsForContact("Jim Res160 (conservator)", active("jm_other"))).toEqual([]);
  });

  it("two contacts sharing a name are kept apart by id", () => {
    const sameName = contacts.filter(c => c.name === "Jim Res160 (conservator)");
    expect(sameName).toHaveLength(2);
    expect(active(sameName[0].id).length).toBe(1);
    expect(active(sameName[1].id).length).toBe(0);
  });
});

// ── Scope rules ────────────────────────────────────────────────────────────
describe("scope", () => {
  it("defaults to active only; the toggle adds discharged/deceased", () => {
    expect(active("ils")).toEqual([]);
    const withPast = visibleRows(index().ils, true);
    expect(lastNames(withPast)).toEqual(["Res155"]);
    expect(withPast[0].statusLabel).toBe("Deceased");
    expect(withPast[0].isActive).toBe(false);
  });

  it("drops soft-deleted profiles and soft-deleted residents", () => {
    const withDeleted = buildResidentsByContact({
      billingProfiles: [
        ...billingProfiles,
        { id: "pX", resident_id: "r_ghost", billing_contact_id: "c3", status: "active" },
        { id: "pY", resident_id: "r1", billing_contact_id: "c3", status: "active", is_soft_deleted: true },
      ],
      residents: [
        ...residents,
        { id: "r_ghost", first_name: "Ghost", last_name: "Aaa", status: "active", assigned_facility_id: "f_abounding", is_soft_deleted: true },
      ],
      facilities,
    });
    expect(lastNames(visibleRows(withDeleted.c3, true))).toEqual(["Res014"]);
  });

  it("counts a resident once even with two profiles on the same contact", () => {
    const twice = buildResidentsByContact({
      billingProfiles: [...billingProfiles, { id: "p_dup", resident_id: "r1", billing_contact_id: "c1", status: "active" }],
      residents,
      facilities,
    });
    expect(visibleRows(twice.c1, false).length).toBe(4);
  });

  it("drops a profile whose resident is not in the fetch", () => {
    const orphan = buildResidentsByContact({
      billingProfiles: [{ id: "pZ", resident_id: "nope", billing_contact_id: "c3", status: "active" }],
      residents,
      facilities,
    });
    expect(orphan.c3).toBeUndefined();
  });

  it("a profile with no billing_contact_id is ignored", () => {
    const none = buildResidentsByContact({
      billingProfiles: [{ id: "pN", resident_id: "r1", billing_contact_id: null, status: "active" }],
      residents,
      facilities,
    });
    expect(none).toEqual({});
  });
});

// ── Home name ──────────────────────────────────────────────────────────────
describe("home name", () => {
  it("uses display_name, never the home number", () => {
    expect(homeName({ display_name: "Legacy Lane Senior Living", name: "#28 Legacy Lane Senior Living", home_number: "28" }))
      .toBe("Legacy Lane Senior Living");
    expect(active("c1")[0].home).toBe("Legacy Lane Senior Living");
    expect(active("c1").some(r => r.home.includes("#"))).toBe(false);
  });

  it("falls back to name with the #NN prefix stripped", () => {
    expect(homeName({ display_name: "  ", name: "#30 Loving Legacy Senior Care" })).toBe("Loving Legacy Senior Care");
  });

  it("says so when there is no home", () => {
    expect(homeName(undefined)).toBe(NO_HOME);
    const homeless = buildResidentsByContact({
      billingProfiles: [{ id: "pH", resident_id: "rH", billing_contact_id: "c3", status: "active" }],
      residents: [{ id: "rH", first_name: "No", last_name: "Home", status: "active", assigned_facility_id: null }],
      facilities,
    });
    expect(homeless.c3[0].home).toBe(NO_HOME);
  });
});

// ── Homes line ─────────────────────────────────────────────────────────────
describe("homes line", () => {
  it("is the distinct homes shown, alphabetical and comma separated", () => {
    expect(homesLine(active("c1"))).toBe(
      "Abounding Peace III Elderly Care, Legacy Lane Senior Living, Legacy Lane Senior Living III, Villa Natomas Elderly Care",
    );
  });

  it("collapses a home two residents share", () => {
    // CEPS-4: Parker and Rose are both at Vita Bella III; Res183 and Res184
    // are both at Golden Heritage III. 8 residents, 6 distinct homes.
    expect(active("c4").length).toBe(8);
    expect(homesLine(active("c4")).split(", ")).toHaveLength(6);
  });
});

// ── Exports ────────────────────────────────────────────────────────────────
describe("exports", () => {
  it("per-contact CSV is Contact, Resident, Home, Status", () => {
    expect(CSV_HEADERS).toEqual(["Contact", "Resident", "Home", "Status"]);
    const rows = csvRowsForContact("CEPS-3 (Last name Letters A-B): POC Madeline", active("c3"));
    expect(rows).toEqual([[
      "CEPS-3 (Last name Letters A-B): POC Madeline",
      "Ellis2 Res014",
      "Vita Bella Elderly Care III",
      "Active",
    ]]);
  });

  it("the all-payee-services CSV covers every payee service contact and no other type", () => {
    const rows = csvRowsForAllPayeeServices(contacts, index(), false);
    // 29 CEPS + Jim Res160 (payee) 1 + Sam 2 = 32 resident rows.
    expect(rows.filter(r => r[1]).length).toBe(32);
    // ILS and the "other" Jim Res160 are not payee_service, so they are absent.
    expect(rows.some(r => r[0] === "ILS")).toBe(false);
    // Every row is 4 wide and no row carries a non-payee-service contact.
    const payeeNames = new Set(contacts.filter(c => c.type === "payee_service").map(c => c.name));
    expect(rows.every(r => r.length === 4 && payeeNames.has(r[0]))).toBe(true);
  });

  it("a payee service contact with nothing shown still gets one blank row", () => {
    const empty = [{ id: "z", name: "Empty Payee", type: "payee_service", status: "active" }];
    expect(csvRowsForAllPayeeServices(empty, {}, false)).toEqual([["Empty Payee", "", "", ""]]);
  });

  it("the toggle widens the all-payee CSV too", () => {
    const ceps6 = "CEPS-6 (Last name Letters F-Hi): POC Maria";
    const discharged = buildResidentsByContact({
      billingProfiles: [...billingProfiles, { id: "pD", resident_id: "rD", billing_contact_id: "c6", status: "active" }],
      residents: [...residents, { id: "rD", first_name: "Past", last_name: "Zeller", status: "discharged", assigned_facility_id: "f_abounding" }],
      facilities,
    });
    const names = (showPast) =>
      csvRowsForAllPayeeServices(contacts, discharged, showPast).filter(r => r[0] === ceps6).map(r => r[1]);
    expect(names(false)).toHaveLength(6);
    expect(names(true)).toHaveLength(7);
    expect(names(true)).toContain("Past Zeller");
  });
});

// ── Copy text ──────────────────────────────────────────────────────────────
describe("copy text", () => {
  it("lists each resident with home and status, then the homes line", () => {
    expect(contactListText("CEPS-9 (Last name Letters S-V): POC Leticia", active("c9"))).toBe([
      "CEPS-9 (Last name Letters S-V): POC Leticia — 2 residents",
      "",
      "Noel1 Res226 — Legacy Lane Senior Living III — Active",
      "Parker8 Res241 — Abounding Peace Elderly Care — Active",
      "",
      "Homes: Abounding Peace Elderly Care, Legacy Lane Senior Living III",
    ].join("\n"));
  });

  it("says so for a contact with none", () => {
    expect(contactListText("Jim Res160 (conservator)", [])).toBe(
      "Jim Res160 (conservator) — 0 residents\nNo residents linked to this contact.",
    );
  });

  it("uses the singular for one resident", () => {
    expect(contactListText("CEPS-7 (Last name Letters C-E): POC Jennifer", active("c7")))
      .toContain("— 1 resident\n");
  });
});

// ── Homes by contact ───────────────────────────────────────────────────────
describe("homes by contact", () => {
  const groups = () => homesByContact(contacts, index(), false);

  it("lists each home once, alphabetically, payee service only", () => {
    const homes = groups().map(g => g.home);
    expect(homes).toEqual([...homes].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
    expect(new Set(homes).size).toBe(homes.length);
    // ILS's deceased resident is at Loving Legacy; ILS is type "other", and the
    // resident is not active, so that home's rows come only from payee services.
    const lovingLegacy = groups().find(g => g.home === "Loving Legacy Senior Care");
    expect(lovingLegacy.rows.map(r => r.name)).toEqual(["Sawyer8 Res022", "Sawyer8 Res052", "Parker6 Res205"]);
    expect(lovingLegacy.rows.some(r => r.name === "Zion2 Res155")).toBe(false);
  });

  it("names the contact for each resident under its home", () => {
    const vita = groups().find(g => g.home === "Vita Bella Elderly Care III");
    expect(vita.rows.map(r => [r.name, r.contactName])).toEqual([
      ["Ellis2 Res014", "CEPS-3 (Last name Letters A-B): POC Madeline"],
      ["Yael4 Res027", "CEPS-7 (Last name Letters C-E): POC Jennifer"],
      ["Wren Res179", "CEPS-4 (Last name Letters O-R Minors): POC Ethan"],
      ["Dana3 Res208", "CEPS-4 (Last name Letters O-R Minors): POC Ethan"],
      ["Morgan3 Res256", "CEPS-2 (Last name Letters W-Z): POC TBD"],
    ]);
  });

  it("covers all 32 payee service residents and no one else", () => {
    expect(groups().reduce((n, g) => n + g.rows.length, 0)).toBe(32);
  });

  it("copies as home, then resident — contact", () => {
    const text = homesByContactText(groups());
    expect(text).toContain("Vita Bella Elderly Care III (5)");
    expect(text).toContain("  Ellis2 Res014 — CEPS-3 (Last name Letters A-B): POC Madeline");
    expect(homesByContactText([])).toBe("No payee service residents to list.");
  });
});

describe("status label", () => {
  it("reads in plain words", () => {
    expect(statusLabel("active")).toBe("Active");
    expect(statusLabel("discharged")).toBe("Discharged");
    expect(statusLabel("deceased")).toBe("Deceased");
    expect(statusLabel("pending")).toBe("Pending");
  });

  it("title-cases an unknown status instead of hiding it", () => {
    expect(statusLabel("on_leave")).toBe("On leave");
    expect(statusLabel("")).toBe("Unknown");
    expect(statusLabel(null)).toBe("Unknown");
  });
});
