// Letterhead / Letter generator — a printable letter on home-specific
// letterhead, optionally addressed RE: a resident.
//
// ── Rendering contract (this document leaves the building) ──────────────────
//  • The letterhead is the home NAME and the home ADDRESS. Nothing else — no
//    phone, email, website, RCFE license number, logo, LLC legal name, home
//    number or "#NN" prefix (CLAUDE.md §3.8). formatFacilityDisplayName() is
//    applied defensively in case a home number ever leaks into the name column.
//  • The per-LLC treatment comes from src/lib/letterheadStyles.js, keyed by the
//    facility's llc_id. A new LLC is one entry there, not a change here.
//  • Residents are resolved through the ACTIVE ASSIGNMENT CHAIN
//    (Room → Bed → Assignment → Resident), the same rule the face sheet uses.
//    resident.assigned_facility_id is a denormalized convenience copy and is
//    never trusted as placement truth (CLAUDE.md §3.1).
//  • Printing emits the letter and nothing else: the app nav, sidebar, the form
//    and every button are hidden by the #letterhead-root visibility rule below.
//    The letterhead sits in normal flow (never position: fixed), so a
//    multi-page letter continues on plain pages — page 1 only carries it.

import { filterAll } from "@/lib/paginatedFetch";
import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Mail, Printer, Building2, User, PenLine } from "lucide-react";
import { GeneratorHeader, PreviewDialog, SectionCard, useGeneratorActions } from "./GeneratorShell";
import { todayLA } from "@/lib/dateLA";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { isInactiveResident } from "@/lib/residentStatus";
import {
  BODY_FONT,
  LETTERHEAD_FONTS_HREF,
  formatAddressLines,
  formatLetterDate,
  getLetterheadStyle,
} from "@/lib/letterheadStyles";

// Only one template today. Built as a real select so adding "Rate Increase",
// "Discharge Notice", … later is a new entry here plus a body default — not a
// restructure of the form.
const LETTER_TEMPLATES = [
  { id: "blank", name: "Blank Letter", body: "" },
];
const DEFAULT_TEMPLATE_ID = "blank";

const NO_RESIDENT = "__none__";

/** A horizontal rule descriptor from the style map. */
function Rule({ rule }) {
  if (!rule) return null;
  const { kind = "single", thickness = 1, color = "#111111", gap = 3, style = {} } = rule;
  if (kind === "double") {
    return (
      <div style={style}>
        <div style={{ borderTop: `${thickness}px solid ${color}` }} />
        <div style={{ height: `${gap}px` }} />
        <div style={{ borderTop: `${thickness}px solid ${color}` }} />
      </div>
    );
  }
  return <div style={{ borderTop: `${thickness}px solid ${color}`, ...style }} />;
}

/**
 * The letterhead block itself. `home` is { name, address } already cleaned.
 */
function LetterheadBlock({ style, home }) {
  const addressLines = formatAddressLines(home.address, style.addressFormat);

  const address = addressLines.length > 0 && (
    <div style={style.address}>
      {addressLines.map((line, i) => <div key={i}>{line}</div>)}
    </div>
  );

  if (style.layout === "split") {
    return (
      <div style={style.block}>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: "24px" }}>
          <div style={style.name}>{home.name}</div>
          <div style={{ flexShrink: 0 }}>{address}</div>
        </div>
        <Rule rule={style.ruleBelowBlock} />
      </div>
    );
  }

  const align = style.align || "left";
  // The name-width rule (LLC-0006) needs an inline-block wrapper so the border
  // tracks the text, not the column.
  const name = style.underlineName ? (
    <span
      style={{
        ...style.name,
        display: "inline-block",
        paddingBottom: `${style.underlineName.gap ?? 6}px`,
        borderBottom: `${style.underlineName.thickness ?? 1}px solid ${style.underlineName.color ?? "#111111"}`,
      }}
    >
      {home.name}
    </span>
  ) : (
    <div style={style.name}>{home.name}</div>
  );

  return (
    <div style={{ textAlign: align, ...style.block }}>
      <Rule rule={style.ruleAboveName} />
      {name}
      <Rule rule={style.ruleBelowName} />
      {style.ornamentBelowName && (
        <div
          style={{
            width: `${style.ornamentBelowName.width ?? 40}px`,
            borderTop: `${style.ornamentBelowName.thickness ?? 1}px solid ${style.ornamentBelowName.color ?? "#111111"}`,
            margin: `${style.ornamentBelowName.gap ?? 10}px auto 0`,
          }}
        />
      )}
      {address}
      <Rule rule={style.ruleBelowAddress} />
      <Rule rule={style.ruleBelowBlock} />
    </div>
  );
}

export default function LetterheadGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [formData, setFormData] = useState({
    template_id: DEFAULT_TEMPLATE_ID,
    facility_id: "",
    resident_id: "",
    body: "",
    signed_by_name: "",
    signed_by_title: "",
    ...init,
  });

  const set = (field, val) => setFormData(p => ({ ...p, [field]: val }));

  // Letterhead fonts are only needed on this screen — load them here instead of
  // taxing every page load from index.html.
  useEffect(() => {
    const existing = document.querySelector(`link[href="${LETTERHEAD_FONTS_HREF}"]`);
    if (existing) return undefined;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = LETTERHEAD_FONTS_HREF;
    document.head.appendChild(link);
    return () => { link.remove(); };
  }, []);

  const letterDate = formatLetterDate(todayLA());

  // ── Homes: active care homes only, grouped by LLC ─────────────────────────
  const { data: facilities = [] } = useQuery({
    queryKey: ["letterhead", "facilities"],
    queryFn: () => base44.entities.Facility.filter({ status: "active", facility_type: "main" }, null, 500),
  });

  const { data: llcs = [] } = useQuery({
    queryKey: ["letterhead", "llcs"],
    queryFn: () => base44.entities.LLC.list(null, 500),
  });

  // Group label is the LLC's trading name (dba_name) when it has one — the
  // legal name otherwise. Screen-only: no LLC name of any kind reaches the
  // printed letter.
  const llcLabelById = useMemo(() => {
    const map = {};
    for (const l of llcs) {
      if (!l?.llc_id) continue;
      map[l.llc_id] = (l.dba_name || "").trim() || (l.name || "").trim() || l.llc_id;
    }
    return map;
  }, [llcs]);

  // [{ llcId, label, homes: [{ id, label }] }] sorted by LLC label then home.
  const homeGroups = useMemo(() => {
    const byLlc = new Map();
    for (const f of facilities) {
      // NEVER home_number and never the "#NN" prefix — the option label is the
      // same clean name that prints on the letterhead.
      const label = formatFacilityDisplayName(f.display_name || f.name) || "(unnamed home)";
      const llcId = f.llc_id || "";
      if (!byLlc.has(llcId)) byLlc.set(llcId, []);
      byLlc.get(llcId).push({ id: f.id, label });
    }
    return Array.from(byLlc.entries())
      .map(([llcId, homes]) => ({
        llcId,
        label: llcLabelById[llcId] || llcId || "Unassigned",
        homes: homes.sort((a, b) => a.label.localeCompare(b.label)),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [facilities, llcLabelById]);

  const facility = useMemo(
    () => facilities.find(f => f.id === formData.facility_id) || null,
    [facilities, formData.facility_id],
  );

  // ── Residents currently placed at the selected home ───────────────────────
  // Assignment is the source of truth for placement (CLAUDE.md §3.1), so this
  // walks Room → Bed → active Assignment → Resident rather than reading the
  // denormalized resident.assigned_facility_id copy.
  const { data: placedResidents = [], isLoading: loadingResidents } = useQuery({
    queryKey: ["letterhead", "placed-residents", formData.facility_id],
    enabled: !!formData.facility_id,
    queryFn: async () => {
      const rooms = await base44.entities.Room.filter({ facility_id: formData.facility_id }, null, 500);
      const roomIds = rooms.map(r => r.id);
      if (!roomIds.length) return [];

      const beds = await filterAll("Bed", { room_id: { $in: roomIds } }, null);
      const bedIds = beds.map(b => b.id);
      if (!bedIds.length) return [];

      const assignments = await filterAll("Assignment", { bed_id: { $in: bedIds }, status: "active" }, null);
      const residentIds = [...new Set(assignments.map(a => a.resident_id).filter(Boolean))];
      if (!residentIds.length) return [];

      const residents = await base44.entities.Resident.filter(
        { id: { $in: residentIds } }, null, residentIds.length,
      );

      return residents
        // A discharged/deceased/archived resident can still carry a stale active
        // assignment row; they are not "currently placed" and must not appear.
        .filter(r => !isInactiveResident(r.status))
        .map(r => ({
          id: r.id,
          name: [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(" ").trim() || "(unnamed)",
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  });

  const resident = useMemo(
    () => placedResidents.find(r => r.id === formData.resident_id) || null,
    [placedResidents, formData.resident_id],
  );

  // Changing the home invalidates any resident picked under the previous one.
  const handleHomeChange = (facilityId) => {
    setFormData(p => ({ ...p, facility_id: facilityId, resident_id: "" }));
  };

  const handleTemplateChange = (templateId) => {
    const tpl = LETTER_TEMPLATES.find(t => t.id === templateId);
    setFormData(p => ({
      ...p,
      template_id: templateId,
      // Only seed a template's body into an untouched letter — never clobber
      // copy the user has already typed.
      body: p.body?.trim() ? p.body : (tpl?.body || ""),
    }));
  };

  const home = {
    name: formatFacilityDisplayName(facility?.display_name || facility?.name) || "",
    address: facility?.address || "",
  };
  const style = getLetterheadStyle(facility?.llc_id);

  const hasSignature = !!formData.signed_by_name.trim();
  const canPrint = !!facility && !!formData.body.trim();

  // Plain-text rendition used by Copy / Download / Save, mirroring the printed
  // letter's content (the visual treatment is print-only by nature).
  const generateContent = () => {
    const addressLines = formatAddressLines(home.address, style.addressFormat);
    const lines = [home.name || "[Home]", ...addressLines, "", letterDate, ""];
    if (resident) lines.push(`RE: ${resident.name}`, "");
    lines.push(formData.body || "");
    if (hasSignature) {
      lines.push("", "", "______________________________", formData.signed_by_name.trim());
      if (formData.signed_by_title.trim()) lines.push(formData.signed_by_title.trim());
    }
    return lines.join("\n");
  };

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(
      generateContent,
      `Letter - ${home.name || "New"}${resident ? ` - ${resident.name}` : ""}`,
      "letterhead_letter",
      editingDocument,
      onBack,
      onSave,
    );

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-slate-700 to-slate-900" icon={Mail} iconBg="bg-slate-500"
        title="Letterhead / Letter" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(formData)} copyMessage={copyMessage} />

      {/* Print: US Letter, letter only — no app chrome, no form, no buttons.
          Same visibility technique as the Face Sheet.
          The browser prints its own date/time, page title, web address and
          page number in the PAGE MARGIN. Setting the @page margin to 0 leaves
          it no room to print them, so they never appear. The 0.75in margin
          is instead built into the letter itself: side padding on the sheet,
          plus a top and bottom spacer row that repeats on every page. */}
      <style>{`
        @page { size: letter portrait; margin: 0; }
        .lh-page-table { width: 100%; border-collapse: collapse; }
        .lh-page-table td { padding: 0; }
        .lh-page-spacer { height: 0; }
        @media print {
          .lh-page-table thead { display: table-header-group; }
          .lh-page-table tfoot { display: table-footer-group; }
          .lh-page-spacer { height: 0.75in; }
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #letterhead-root, #letterhead-root * { visibility: visible !important; }
          #letterhead-root {
            position: absolute; left: 0; top: 0;
            width: 100%; max-width: none; min-height: 0;
            margin: 0; padding: 0 0.75in !important; border: 0; box-shadow: none;
            box-sizing: border-box;
          }
          /* Belt-and-braces on top of the visibility rule: anything marked
             .lh-no-print (and the resident sticky bar, which carries
             print:hidden of its own) also leaves the flow entirely. */
          .lh-no-print { display: none !important; }
        }
      `}</style>

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          {/* ── Form ───────────────────────────────────────────────────── */}
          <div className="lg:col-span-1 space-y-6 lh-no-print">
            <SectionCard number="1" icon={Mail} iconColor="bg-slate-600" title="Letter Setup">
              <div>
                <Label className="text-xs text-gray-600">Letter Template <span className="text-red-500">*</span></Label>
                <Select value={formData.template_id} onValueChange={handleTemplateChange}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Choose template..." /></SelectTrigger>
                  <SelectContent>
                    {LETTER_TEMPLATES.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-xs text-gray-600">Home <span className="text-red-500">*</span></Label>
                <Select value={formData.facility_id} onValueChange={handleHomeChange}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Choose home..." /></SelectTrigger>
                  <SelectContent>
                    {homeGroups.map(group => (
                      <SelectGroup key={group.llcId || "none"}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.homes.map(h => <SelectItem key={h.id} value={h.id}>{h.label}</SelectItem>)}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
                {!facility && (
                  <p className="text-xs text-gray-500 mt-1">The letterhead style is set by the home's LLC.</p>
                )}
              </div>

              <div>
                <Label className="text-xs text-gray-600">Resident (optional)</Label>
                <Select
                  value={formData.resident_id || NO_RESIDENT}
                  onValueChange={v => set("resident_id", v === NO_RESIDENT ? "" : v)}
                  disabled={!facility}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder={facility ? "None" : "Select a home first"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_RESIDENT}>None</SelectItem>
                    {placedResidents.map(r => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-gray-500 mt-1">
                  {!facility
                    ? "Residents load once a home is selected."
                    : loadingResidents
                      ? "Loading residents…"
                      : placedResidents.length === 0
                        ? "No residents are currently placed at this home."
                        : "Adds a RE: line to the letter."}
                </p>
              </div>
            </SectionCard>

            <SectionCard number="2" icon={PenLine} iconColor="bg-slate-600" title="Letter Body">
              <div>
                <Label className="text-xs text-gray-600">Body <span className="text-red-500">*</span></Label>
                <Textarea
                  value={formData.body}
                  onChange={e => set("body", e.target.value)}
                  rows={18}
                  placeholder="Type the letter here. Line breaks and paragraph spacing print exactly as typed."
                  className="mt-1 text-sm leading-relaxed"
                />
              </div>
            </SectionCard>

            <SectionCard number="3" icon={User} iconColor="bg-slate-600" title="Signed By">
              <div>
                <Label className="text-xs text-gray-600">Name</Label>
                <Input
                  value={formData.signed_by_name}
                  onChange={e => set("signed_by_name", e.target.value)}
                  className="mt-1"
                  placeholder="e.g. Mark Labella"
                />
              </div>
              <div>
                <Label className="text-xs text-gray-600">Title</Label>
                <Input
                  value={formData.signed_by_title}
                  onChange={e => set("signed_by_title", e.target.value)}
                  className="mt-1"
                  placeholder="e.g. Executive Director"
                />
              </div>
              <p className="text-xs text-gray-500">
                The signature block appears only when a name is entered — no empty signature lines.
              </p>
            </SectionCard>
          </div>

          {/* ── Letter ─────────────────────────────────────────────────── */}
          <div className="lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between lh-no-print">
              <div>
                <h3 className="font-bold text-gray-800">Letter</h3>
                <p className="text-xs text-gray-500">
                  {facility
                    ? "Letterhead styled for this home's LLC. Only the letter prints."
                    : "Select a home to build the letterhead."}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setIsPreviewOpen(true)}>
                  Text Preview
                </Button>
                <Button size="sm" onClick={() => window.print()} disabled={!canPrint}>
                  <Printer className="w-4 h-4 mr-2" />
                  Print / Save as PDF
                </Button>
              </div>
            </div>

            <Card className="border-gray-200 bg-gray-100">
              <CardContent className="p-6">
                {/* The printed artifact. On screen this is a letter-width sheet;
                    print CSS above strips the paper chrome and drops it onto the
                    page at the @page margins. */}
                <div
                  id="letterhead-root"
                  className="bg-white mx-auto shadow-sm"
                  style={{
                    width: "100%",
                    maxWidth: "7in",
                    minHeight: "9in",
                    padding: "0.5in",
                    fontFamily: BODY_FONT,
                    color: "#111111",
                  }}
                >
                  {facility ? (
                    <table className="lh-page-table">
                      <thead><tr><td><div className="lh-page-spacer" /></td></tr></thead>
                      <tfoot><tr><td><div className="lh-page-spacer" /></td></tr></tfoot>
                      <tbody><tr><td>
                      <LetterheadBlock style={style} home={home} />

                      <div style={{ textAlign: style.dateAlign || "right", fontSize: "12.5px", marginBottom: "26px" }}>
                        {letterDate}
                      </div>

                      {resident && (
                        <div style={{ fontWeight: 700, fontSize: "12.5px", marginBottom: "20px" }}>
                          RE: {resident.name}
                        </div>
                      )}

                      <div style={{ whiteSpace: "pre-wrap", fontSize: "12.5px", lineHeight: 1.65 }}>
                        {formData.body}
                      </div>

                      {hasSignature && (
                        <div style={{ marginTop: "56px", breakInside: "avoid" }}>
                          {/* Blank space above the rule is the wet-signature area. */}
                          <div style={{ width: "260px", borderTop: "1px solid #111111", paddingTop: "6px" }}>
                            <div style={{ fontSize: "12.5px" }}>{formData.signed_by_name.trim()}</div>
                            {formData.signed_by_title.trim() && (
                              <div style={{ fontSize: "11.5px", color: "#374151" }}>
                                {formData.signed_by_title.trim()}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                      </td></tr></tbody>
                    </table>
                  ) : (
                    <div className="flex flex-col items-center justify-center text-center py-24 text-gray-400">
                      <Building2 className="w-8 h-8 mb-3" />
                      <p className="text-sm">Choose a home to see its letterhead.</p>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog
        open={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        title="Letter (text)"
        content={generateContent()}
      />
    </div>
  );
}
