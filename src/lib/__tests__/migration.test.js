import { describe, it, expect } from "vitest";
import {
  mapCareNoteType, selectUnmigrated, buildResidentNotePayload, COMM_PREFIX,
} from "@/lib/careNoteMigration";

describe("mapCareNoteType", () => {
  it("care -> care, no prefix", () => {
    expect(mapCareNoteType("care")).toEqual({ note_type: "care", prefix: "" });
  });
  it("communication -> internal, prefixed", () => {
    expect(mapCareNoteType("communication")).toEqual({ note_type: "internal", prefix: COMM_PREFIX });
  });
  it("internal -> internal, no prefix", () => {
    expect(mapCareNoteType("internal")).toEqual({ note_type: "internal", prefix: "" });
  });
  it("unknown -> internal (defensive)", () => {
    expect(mapCareNoteType("weird").note_type).toBe("internal");
    expect(mapCareNoteType(undefined).note_type).toBe("internal");
  });
});

describe("selectUnmigrated — idempotency", () => {
  const careNotes = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];

  it("returns all when nothing migrated yet", () => {
    expect(selectUnmigrated(careNotes, []).map(c => c.id)).toEqual(["c1", "c2", "c3"]);
  });

  it("skips already-migrated source ids", () => {
    const existing = [{ source_care_note_id: "c1" }, { source_care_note_id: "c3" }];
    expect(selectUnmigrated(careNotes, existing).map(c => c.id)).toEqual(["c2"]);
  });

  it("a second run after full migration selects nothing (idempotent)", () => {
    const firstRun = selectUnmigrated(careNotes, []);
    const created = firstRun.map(c => ({ source_care_note_id: c.id }));
    const secondRun = selectUnmigrated(careNotes, created);
    expect(secondRun).toEqual([]);
  });

  it("handles null inputs", () => {
    expect(selectUnmigrated(null, null)).toEqual([]);
  });
});

describe("buildResidentNotePayload", () => {
  it("carries source id and maps type + body prefix", () => {
    const p = buildResidentNotePayload({ id: "c9", resident_id: "r1", note_text: "hello", note_type: "communication" });
    expect(p.source_care_note_id).toBe("c9");
    expect(p.resident_id).toBe("r1");
    expect(p.note_type).toBe("internal");
    expect(p.body).toBe(`${COMM_PREFIX}hello`);
    expect(p.pinned).toBe(false);
    expect(p.attachments).toEqual([]);
    expect(p.thread).toEqual([]);
  });

  it("care note keeps body unprefixed", () => {
    const p = buildResidentNotePayload({ id: "c1", resident_id: "r1", note_text: "vitals ok", note_type: "care" });
    expect(p.body).toBe("vitals ok");
    expect(p.note_type).toBe("care");
  });
});
