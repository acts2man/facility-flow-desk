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
import { PenLine, Home, User, FileText, Printer } from "lucide-react";
import { GeneratorHeader, SectionCard, SummaryField, useGeneratorActions } from "./GeneratorShell";
import { todayLA } from "@/lib/dateLA";
import { isCareHomeFacility } from "@/lib/myHomesNav";
import { isInactiveResident } from "@/lib/residentStatus";
import {
  getLetterheadStyle, fontHrefForStyle, letterheadHomeName, splitAddress,
  formatLetterDate, LETTER_BODY_FONT,
} from "@/lib/letterheadStyles";

/**
 * Letterhead / Letter generator — a printable letter on home-specific
 * letterhead, optionally addressed RE: a specific resident.
 *
 * Shares the generator chrome (GeneratorHeader / SectionCard / SummaryField /
 * useGeneratorActions) with every other generator in this module. What differs
 * is the output: the siblings emit monospace-ish plain text into a <pre>, while
 * a letter has to actually LOOK like a letter, so the preview panel renders the
 * real styled document and that same node is the print root — the preview is
 * literally what prints.
 *
 * Per-LLC letterhead styling lives in src/lib/letterheadStyles.js. Adding an LLC
 * is one entry in that map; nothing here changes.
 *
 * WHAT NEVER APPEARS: phone, email, website, logo, license number, LLC legal
 * name, home_number, or any "#NN" prefix. The letterhead is two lines — home
 * display name and home address.
 */

// Only one template today; modelled as a real select so adding the next one is
// an entry here rather than a restructure of the form.
const LETTER_TEMPLATES = [
  { value: "blank", label: "Blank Letter" },
];

const residentFullName = (r) =>
  [r?.first_name, r?.middle_name, r?.last_name].filter(Boolean).join(" ").trim();

/** Load a style's Google Fonts once per href. Fonts must be present before the
 *  browser paints the print preview, so this runs on selection, not on print. */
function useLetterheadFont(style) {
  const href = fontHrefForStyle(style);
  useEffect(() => {
    if (!href) return;
    if (document.querySelector(`link[data-letterhead-font="${href}"]`)) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.setAttribute("data-letterhead-font", href);
    document.head.appendChild(link);
  }, [href]);
}

export default function LetterheadLetterGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [template, setTemplate] = useState(init.template || "blank");
  const [homeId, setHomeId] = useState(init.homeId || "");
  const [residentId, setResidentId] = useState(init.residentId || "");
  const [body, setBody] = useState(init.body || "");
  const [signerName, setSignerName] = useState(init.signerName || "");
  const [signerTitle, setSignerTitle] = useState(init.signerTitle || "");

  const letterDate = formatLetterDate(todayLA());

  // ── Homes, grouped by LLC ───────────────────────────────────────────────────
  const { data: facilities = [] } = useQuery({
    queryKey: ["letterhead", "facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["letterhead", "llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  // Active care homes only. isCareHomeFacility is the SHARED facility_type
  // === 'main' test, so this list can never drift from the My Homes switcher
  // or the Facilities page.
  const homes = useMemo(
    () => (facilities || []).filter(f => f?.status === "active" && isCareHomeFacility(f)),
    [facilities],
  );

  // Grouped by the facility's llc_id — the canonical LLC key (CLAUDE.md §3.3).
  // Homes whose LLC has no directory row still get a group so they stay
  // selectable rather than silently vanishing from the list.
  const homeGroups = useMemo(() => {
    const llcByCode = Object.fromEntries((llcs || []).filter(l => l.llc_id).map(l => [l.llc_id, l]));
    const groups = new Map();
    for (const f of homes) {
      const code = f.llc_id || "";
      if (!groups.has(code)) {
        groups.set(code, { code, label: llcByCode[code]?.name || "Unassigned LLC", homes: [] });
      }
      groups.get(code).homes.push(f);
    }
    for (const g of groups.values()) {
      g.homes.sort((a, b) => letterheadHomeName(a).localeCompare(letterheadHomeName(b)));
    }
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [homes, llcs]);

  const facility = useMemo(() => homes.find(f => f.id === homeId) || null, [homes, homeId]);

  // ── Residents currently placed at the selected home ─────────────────────────
  // Resolved through the placement chain Assignment → Bed → Room → Facility.
  // resident.assigned_facility_id is a denormalized convenience copy and is NOT
  // the source of truth (CLAUDE.md §3.1), so it is never consulted here.
  const { data: homeResidents = [], isFetching: loadingResidents } = useQuery({
    queryKey: ["letterhead", "home-residents", homeId],
    enabled: !!homeId,
    queryFn: async () => {
      const rooms = await base44.entities.Room.filter({ facility_id: homeId });
      const roomIds = (rooms || []).map(r => r.id).filter(Boolean);
      if (!roomIds.length) return [];

      const beds = await base44.entities.Bed.filter({ room_id: { $in: roomIds } });
      const bedIds = (beds || []).map(b => b.id).filter(Boolean);
      if (!bedIds.length) return [];

      const assignments = await base44.entities.Assignment.filter({
        bed_id: { $in: bedIds },
        status: "active",
      });
      const residentIds = [...new Set((assignments || []).map(a => a.resident_id).filter(Boolean))];
      if (!residentIds.length) return [];

      const residents = await base44.entities.Resident.filter({ id: { $in: residentIds } });
      return (residents || [])
        .filter(r => !isInactiveResident(r?.status))
        .sort((a, b) => residentFullName(a).localeCompare(residentFullName(b)));
    },
  });

  // Switching homes drops a resident who isn't placed at the new home, so the
  // letter can never carry a RE: line for someone who lives somewhere else.
  useEffect(() => {
    if (!residentId) return;
    if (loadingResidents) return;
    if (!homeResidents.some(r => r.id === residentId)) setResidentId("");
  }, [homeId, homeResidents, loadingResidents, residentId]);

  const resident = useMemo(
    () => homeResidents.find(r => r.id === residentId) || null,
    [homeResidents, residentId],
  );

  // ── Letterhead style ────────────────────────────────────────────────────────
  const style = getLetterheadStyle(facility?.llc_id);
  useLetterheadFont(style);

  const homeName = facility ? letterheadHomeName(facility) : "";
  const address = (facility?.address || "").trim();
  const { street, locality } = splitAddress(address);
  const reName = resident ? residentFullName(resident) : "";
  const isReady = !!facility && !!body.trim();

  // Plain-text rendition for Copy / Download / Save Document — the styled letter
  // is what prints; this is what the sibling generators' actions expect.
  const generateContent = () => {
    const lines = [homeName || "[Home]"];
    if (address) lines.push(address);
    lines.push("", letterDate, "");
    if (reName) lines.push(`RE: ${reName}`, "");
    lines.push(body.trim() || "[Letter body]");
    if (signerName.trim()) {
      lines.push("", "", "______________________________", signerName.trim());
      if (signerTitle.trim()) lines.push(signerTitle.trim());
    }
    return lines.join("\n");
  };

  const formData = { template, homeId, residentId, body, signerName, signerTitle };
  const { copyMessage, handleCopy, handleDownload, handlePrint, handleSave } = useGeneratorActions(
    generateContent,
    `Letter — ${homeName || "New"}${reName ? ` — ${reName}` : ""}`,
    "letterhead_letter",
    editingDocument,
    onBack,
    onSave,
  );

  const rules = style.rules || {};
  const rule = (kind) => (kind ? <div key={kind} className={`lh-rule lh-rule-${kind}`} /> : null);

  const addressBlock = () => {
    if (!address) return null;
    if (style.address === "stacked") {
      return (
        <div className="lh-address">
          <div>{street}</div>
          {locality && <div>{locality}</div>}
        </div>
      );
    }
    if (style.address === "middot") {
      return <div className="lh-address">{locality ? `${street} · ${locality}` : street}</div>;
    }
    return <div className="lh-address">{address}</div>;
  };

  // Split and bar arrangements wrap the same name/address pair differently;
  // every other layout is one aligned stack.
  const letterhead = () => {
    if (style.layout === "split") {
      return (
        <header className="lh-head lh-head-split">
          {rule(rules.above)}
          <div className="lh-split-row">
            <div className="lh-name">{homeName}</div>
            {addressBlock()}
          </div>
          {rule(rules.below)}
        </header>
      );
    }
    if (style.layout === "bar") {
      return (
        <header className="lh-head lh-head-bar">
          {rule(rules.above)}
          <div className="lh-bar-inner">
            <div className="lh-name">{homeName}</div>
            {rule(rules.mid)}
            {addressBlock()}
          </div>
          {rule(rules.below)}
        </header>
      );
    }
    return (
      <header className={`lh-head lh-head-${style.layout}`}>
        {rule(rules.above)}
        <div className="lh-name">{homeName}</div>
        {rule(rules.mid)}
        {addressBlock()}
        {rule(rules.below)}
      </header>
    );
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <style>{`
        /* ── The document. One node, shown on screen AND printed, so the
              preview is literally what comes out of the printer. ─────────── */
        #lh-doc {
          background: #fff;
          color: #111;
          width: 8.5in;
          max-width: 100%;
          min-height: 11in;
          margin: 0 auto;
          padding: 0.75in;
          box-sizing: border-box;
          font-family: ${LETTER_BODY_FONT};
          font-size: 12.5px;
          line-height: 1.6;
        }
        #lh-doc .lh-head { break-inside: avoid; page-break-inside: avoid; }
        #lh-doc .lh-head-centered { text-align: center; }
        #lh-doc .lh-head-left { text-align: left; }
        #lh-doc .lh-head-right { text-align: right; }
        #lh-doc .lh-split-row {
          display: flex; align-items: flex-end; justify-content: space-between; gap: 24px;
        }
        #lh-doc .lh-split-row .lh-address { text-align: right; }
        #lh-doc .lh-head-bar .lh-bar-inner {
          border-left: 5px solid ${style.barColor || "#B8860B"};
          padding-left: 14px;
        }

        /* Rule vocabulary shared by every style; which slots are used is data. */
        #lh-doc .lh-rule-hairline { border-top: 1px solid #111; margin: 8px 0; }
        #lh-doc .lh-rule-solid2   { border-top: 2px solid #111; margin: 10px 0 0; }
        #lh-doc .lh-rule-double {
          border-top: 1px solid #111; border-bottom: 1px solid #111;
          height: 3px; margin: 8px auto; width: 100%;
        }
        #lh-doc .lh-rule-double-hairline {
          border-top: 1px solid #111; border-bottom: 1px solid #111;
          height: 3px; margin: 10px 0 0; width: 100%;
        }
        #lh-doc .lh-rule-ornament {
          border-top: 1px solid #111; width: 40px; margin: 10px auto;
        }

        /* ── Letter body ─────────────────────────────────────────────────── */
        #lh-doc .lh-date { margin-top: 34px; }
        #lh-doc .lh-date-left   { text-align: left; }
        #lh-doc .lh-date-center { text-align: center; }
        #lh-doc .lh-date-right  { text-align: right; }
        #lh-doc .lh-re { margin-top: 22px; font-weight: 700; }
        #lh-doc .lh-body { margin-top: 22px; white-space: pre-wrap; }
        #lh-doc .lh-placeholder { color: #9ca3af; font-style: italic; }
        /* Signature block: the two margins together leave roughly 0.8in of
           blank space above the rule for a wet signature. */
        #lh-doc .lh-sig { margin-top: 40px; break-inside: avoid; page-break-inside: avoid; }
        #lh-doc .lh-sig-line {
          border-top: 1px solid #111; width: 260px; margin-top: 40px; padding-top: 5px;
        }
        #lh-doc .lh-sig-name { font-weight: 700; }

        /* Per-LLC letterhead treatment (data-driven, see letterheadStyles.js) */
        ${(style.css || "").replace(/\.lh-/g, "#lh-doc .lh-")}

        /* ── Print: US Letter, letter only, no app chrome ─────────────────── */
        @page { size: letter portrait; margin: 0.75in; }
        @media print {
          html, body { background: #fff !important; }
          /* Hides EVERY app surface — sidebar, nav, the sticky generator header,
             the form, and any sticky resident bar — then re-shows the letter. */
          body * { visibility: hidden !important; }
          #lh-doc, #lh-doc * { visibility: visible !important; }
          #lh-doc {
            position: absolute; left: 0; top: 0;
            width: 100%; max-width: none; min-height: 0;
            margin: 0; padding: 0;
            box-shadow: none !important;
            -webkit-print-color-adjust: exact; print-color-adjust: exact;
          }
          /* Also remove controls from flow so they leave no blank space. */
          .lh-no-print { display: none !important; }
        }
      `}</style>

      <div className="lh-no-print">
        <GeneratorHeader
          gradient="from-slate-700 to-slate-900"
          icon={PenLine}
          iconBg="bg-slate-600"
          title="Letterhead / Letter"
          onBack={onBack}
          onCopy={handleCopy}
          onDownload={handleDownload}
          onPrint={handlePrint}
          onSave={() => handleSave(formData)}
          copyMessage={copyMessage}
        />
      </div>

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          {/* ── Form ────────────────────────────────────────────────────── */}
          <div className="space-y-6 lh-no-print">
            <SectionCard number="1" icon={FileText} iconColor="bg-slate-600" title="Letter Template">
              <div>
                <Label className="text-xs text-gray-600">Template</Label>
                <Select value={template} onValueChange={setTemplate}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {LETTER_TEMPLATES.map(t => (
                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </SectionCard>

            <SectionCard number="2" icon={Home} iconColor="bg-slate-600" title="Home">
              <div>
                <Label className="text-xs text-gray-600">Home (letterhead)</Label>
                <Select value={homeId} onValueChange={setHomeId}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select a home..." /></SelectTrigger>
                  <SelectContent>
                    {homeGroups.map(group => (
                      <SelectGroup key={group.code || "none"}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.homes.map(f => (
                          <SelectItem key={f.id} value={f.id}>{letterheadHomeName(f)}</SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-gray-500 mt-1">
                  Sets the letterhead name, address, and per-LLC styling.
                </p>
              </div>
            </SectionCard>

            <SectionCard number="3" icon={User} iconColor="bg-slate-600" title="Resident (optional)">
              <div>
                <Label className="text-xs text-gray-600">RE: Resident</Label>
                <Select
                  value={residentId || "none"}
                  onValueChange={v => setResidentId(v === "none" ? "" : v)}
                  disabled={!homeId}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder={homeId ? "None" : "Select a home first"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {homeResidents.map(r => (
                      <SelectItem key={r.id} value={r.id}>{residentFullName(r)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-gray-500 mt-1">
                  {!homeId
                    ? "Residents load once a home is selected."
                    : loadingResidents
                      ? "Loading residents…"
                      : homeResidents.length === 0
                        ? "No active residents currently placed at this home."
                        : "Currently placed at this home (by active assignment)."}
                </p>
              </div>
            </SectionCard>

            <SectionCard number="4" icon={PenLine} iconColor="bg-slate-600" title="Letter Body">
              <div>
                <Label className="text-xs text-gray-600">Body</Label>
                <Textarea
                  value={body}
                  onChange={e => setBody(e.target.value)}
                  className="mt-1 min-h-[320px] text-sm leading-relaxed"
                  placeholder={"Dear …\n\nWrite the letter here. Line breaks and paragraph spacing print exactly as typed."}
                />
                <p className="text-[11px] text-gray-500 mt-1">
                  Plain text. Your line breaks and blank lines are preserved.
                </p>
              </div>
            </SectionCard>

            <SectionCard number="5" icon={User} iconColor="bg-slate-600" title="Signed By (optional)">
              <div className="space-y-4">
                <div>
                  <Label className="text-xs text-gray-600">Name</Label>
                  <Input value={signerName} onChange={e => setSignerName(e.target.value)} className="mt-1" placeholder="Name" />
                </div>
                <div>
                  <Label className="text-xs text-gray-600">Title</Label>
                  <Input value={signerTitle} onChange={e => setSignerTitle(e.target.value)} className="mt-1" placeholder="Title" />
                </div>
                <p className="text-[11px] text-gray-500">
                  The signature block prints only when a name is entered — never an empty line.
                </p>
              </div>
            </SectionCard>

            <Card className="bg-gradient-to-br from-slate-50 to-gray-100 border-slate-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Letter Summary</h3>
                <SummaryField label="Home" value={homeName} />
                <SummaryField label="RE: Resident" value={reName} />
                <SummaryField label="Letterhead Style" value={facility ? (style.name || facility.llc_id) : ""} />
                <SummaryField label="Date" value={letterDate} />
              </CardContent>
            </Card>
          </div>

          {/* ── Live letter — this exact node is the print root ──────────── */}
          <div className="lg:col-span-2">
            <div className="lh-no-print flex items-center justify-between gap-3 mb-3">
              <p className="text-xs text-gray-500">
                Live preview — this is exactly what prints.
              </p>
              <Button size="sm" onClick={() => window.print()} disabled={!isReady}>
                <Printer className="w-3.5 h-3.5 mr-1.5" />Print / Save as PDF
              </Button>
            </div>

            <div className="overflow-x-auto">
              <div id="lh-doc" className="shadow-lg border border-gray-200">
                {facility ? letterhead() : (
                  <header className="lh-head lh-head-centered">
                    <div className="lh-placeholder">Select a home to set the letterhead</div>
                  </header>
                )}

                <div className={`lh-date lh-date-${style.dateAlign || "right"}`}>{letterDate}</div>

                {reName && <p className="lh-re">RE: {reName}</p>}

                <div className="lh-body">
                  {body.trim()
                    ? body
                    : <span className="lh-placeholder">Your letter body will appear here.</span>}
                </div>

                {signerName.trim() && (
                  <div className="lh-sig">
                    <div className="lh-sig-line" />
                    <div className="lh-sig-name">{signerName.trim()}</div>
                    {signerTitle.trim() && <div className="lh-sig-title">{signerTitle.trim()}</div>}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
