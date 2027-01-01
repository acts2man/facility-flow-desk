// LIC 624 - Unusual Incident/Injury Report. Pick a home, then a saved incident report (or start blank), check what
// filled in, and download the state's own form. The CRM fills what it knows; everything else stays blank for a person.
// Nothing is saved and nothing is sent to licensing from here.
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileWarning, Download } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { GeneratorHeader, SectionCard } from "./GeneratorShell";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { buildLic624Data, TYPE_KEYS, TYPE_LABELS } from "@/lib/lic624";
import { dataForIncident, loadResidents, pdfBytes, openOrDownload, lic624Filename } from "@/lib/lic624Api";
import { incidentResidentIds } from "@/lib/incidentReports";
import { todayLA } from "@/lib/dateLA";

const NOTIFY = [
  ["licensing", "Licensing"], ["aps", "Adult/Child Protective Services"], ["ombudsman", "Long Term Care Ombudsman"],
  ["guardian", "Parent/Guardian/Conservator"], ["lawEnforcement", "Law enforcement"], ["placement", "Placement agency"],
];
const TEXTS = [
  ["description", "Describe the event (date, time, location, who, what led up to it, how residents were affected)"],
  ["observed", "Person(s) who observed the incident"],
  ["immediateAction", "Immediate action taken (include persons contacted)"],
  ["treatment", "Medical treatment given (nature)"],
  ["followUp", "Follow-up treatment, if any"],
  ["actionPlanned", "Action taken or planned (by whom, expected result)"],
  ["comments", "Licensee / supervisor comments"],
];

export default function Lic624Generator({ onBack }) {
  const { toast } = useToast();
  const [facilityId, setFacilityId] = useState("");
  const [incidentId, setIncidentId] = useState("");
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);

  const { data: facilities = [] } = useQuery({ queryKey: ["lic624", "facilities"], queryFn: () => base44.entities.Facility.list("name", 500) });
  const homes = useMemo(
    () => facilities.filter((f) => f.facility_type === "main" && f.status !== "inactive").sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true })),
    [facilities],
  );
  const facility = homes.find((f) => f.id === facilityId) || null;

  const { data: reports = [] } = useQuery({
    queryKey: ["lic624", "reports", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const ch = (await base44.entities.CareHome.filter({ facility_id: facilityId }))[0];
      if (!ch) return [];
      const list = await base44.entities.IncidentReport.filter({ care_home_id: ch.id }, "-reported_at", 100);
      const ids = [...new Set(list.flatMap(incidentResidentIds))];
      const res = ids.length ? await loadResidents(ids) : [];
      return list.map((i) => ({ ...i, _who: res.find((r) => String(r.id) === String(i.client_profile_id)) }));
    },
  });

  const pick = async (id, fac = facility) => {
    setIncidentId(id);
    if (!id) { setData(buildLic624Data({ facility: fac, residents: [], today: todayLA() })); return; }
    setBusy(true);
    try { setData((await dataForIncident(reports.find((r) => r.id === id))).data); }
    catch (e) { toast({ title: "Could not load the report", description: e.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const set = (k, v) => setData((d) => ({ ...d, [k]: v }));
  const setResident = (i, k, v) => setData((d) => ({ ...d, residents: d.residents.map((r, j) => (j === i ? { ...r, [k]: v } : r)) }));
  const toggleType = (k) => setData((d) => ({ ...d, typeKeys: d.typeKeys.includes(k) ? d.typeKeys.filter((x) => x !== k) : [...d.typeKeys, k] }));

  const download = async () => {
    setBusy(true);
    try { openOrDownload(await pdfBytes(data), lic624Filename(data)); }
    catch (e) { toast({ title: "Could not make the PDF", description: e.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-red-700 to-red-900" icon={FileWarning} iconBg="bg-red-500" title="LIC 624 - Unusual Incident/Injury Report"
        onBack={onBack} onCopy={() => {}} onDownload={() => {}} onPrint={() => {}} onSave={() => {}} copyMessage="" />
      <div className="max-w-4xl mx-auto p-6 space-y-6">
        <SectionCard number="1" icon={FileWarning} iconColor="bg-red-600" title="Home and report">
          <Label>Care home</Label>
          <select className="border rounded px-2 py-2 text-sm w-full bg-white" value={facilityId}
            onChange={(e) => { setFacilityId(e.target.value); setIncidentId(""); const f = homes.find((h) => h.id === e.target.value); setData(f ? buildLic624Data({ facility: f, residents: [], today: todayLA() }) : null); }}>
            <option value="">Pick a home</option>
            {homes.map((h) => <option key={h.id} value={h.id}>{formatFacilityDisplayName(h.display_name || h.name)}</option>)}
          </select>
          {facility && (
            <>
              <Label className="mt-3 block">Saved incident report</Label>
              <select className="border rounded px-2 py-2 text-sm w-full bg-white" value={incidentId} onChange={(e) => pick(e.target.value)}>
                <option value="">Start a blank form for this home</option>
                {reports.map((r) => (
                  <option key={r.id} value={r.id}>
                    {(r.reported_at || "").slice(0, 10)} - {r.incident_type} - {r._who ? `${r._who.first_name} ${r._who.last_name}` : "resident not named"}
                  </option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-2">The home, resident, dates and the saved description fill in from the CRM. Anything the CRM does not know stays blank. Check it, type what is missing, then download. Licensing must be told by the next working day and the written report is due within 7 days; this page does not send anything.</p>
            </>
          )}
        </SectionCard>

        {data && (
          <>
            <SectionCard number="2" icon={FileWarning} iconColor="bg-red-600" title="Home and residents">
              <div className="grid md:grid-cols-2 gap-3">
                <div><Label>Name of facility</Label><Input value={data.facilityName} onChange={(e) => set("facilityName", e.target.value)} /></div>
                <div><Label>Facility file number</Label><Input value={data.fileNumber} onChange={(e) => set("fileNumber", e.target.value)} /></div>
                <div><Label>Address</Label><Input value={data.street} onChange={(e) => set("street", e.target.value)} /></div>
                <div><Label>City, state, zip</Label><Input value={data.cityStateZip} onChange={(e) => set("cityStateZip", e.target.value)} /></div>
              </div>
              {(data.residents.length ? data.residents : [{ name: "", dateOccurred: "", age: "", sex: "", admitted: "" }]).map((r, i) => (
                <div key={i} className="grid grid-cols-2 md:grid-cols-5 gap-2 mt-3">
                  {[["name", "Resident"], ["dateOccurred", "Date occurred"], ["age", "Age"], ["sex", "Sex"], ["admitted", "Date of admission"]].map(([k, l]) => (
                    <div key={k}><Label className="text-xs">{l}</Label>
                      <Input value={r[k]} onChange={(e) => (data.residents.length ? setResident(i, k, e.target.value) : set("residents", [{ ...r, [k]: e.target.value }]))} /></div>
                  ))}
                </div>
              ))}
              {data.residents.length > 0 && data.residents.length < 4 && (
                <Button variant="outline" size="sm" className="mt-2" onClick={() => set("residents", [...data.residents, { name: "", dateOccurred: data.residents[0].dateOccurred, age: "", sex: "", admitted: "" }])}>Add a resident</Button>
              )}
            </SectionCard>

            <SectionCard number="3" icon={FileWarning} iconColor="bg-red-600" title="Type of incident">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-1 text-sm">
                {TYPE_KEYS.map((k) => (
                  <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={data.typeKeys.includes(k)} onChange={() => toggleType(k)} />{TYPE_LABELS[k]}</label>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="4" icon={FileWarning} iconColor="bg-red-600" title="What happened and what was done">
              {TEXTS.map(([k, l]) => (
                <div key={k} className="mb-3"><Label>{l}</Label><Textarea rows={k === "description" ? 6 : 3} value={data[k]} onChange={(e) => set(k, e.target.value)} /></div>
              ))}
              <Label>Medical treatment necessary?</Label>
              <div className="flex gap-4 text-sm mb-3">
                {[["Yes", true], ["No", false], ["Not answered", null]].map(([l, v]) => (
                  <label key={l} className="flex items-center gap-1"><input type="radio" checked={data.medicalYes === v} onChange={() => set("medicalYes", v)} />{l}</label>
                ))}
              </div>
              <div className="grid md:grid-cols-2 gap-3">
                <div><Label>Where administered</Label><Input value={data.whereAdministered} onChange={(e) => set("whereAdministered", e.target.value)} /></div>
                <div><Label>Administered by</Label><Input value={data.administeredBy} onChange={(e) => set("administeredBy", e.target.value)} /></div>
                <div className="md:col-span-2"><Label>Name of attending physician</Label><Input value={data.physician} onChange={(e) => set("physician", e.target.value)} /></div>
              </div>
            </SectionCard>

            <SectionCard number="5" icon={FileWarning} iconColor="bg-red-600" title="Signatures and who was notified">
              <div className="grid md:grid-cols-2 gap-3">
                <div><Label>Report submitted by (name and title)</Label><Input value={data.submittedBy} onChange={(e) => set("submittedBy", e.target.value)} /></div>
                <div><Label>Date</Label><Input value={data.submittedDate} onChange={(e) => set("submittedDate", e.target.value)} placeholder="MM/DD/YYYY" /></div>
                <div><Label>Reviewed / approved by (name and title)</Label><Input value={data.reviewedBy} onChange={(e) => set("reviewedBy", e.target.value)} /></div>
                <div><Label>Date</Label><Input value={data.reviewedDate} onChange={(e) => set("reviewedDate", e.target.value)} placeholder="MM/DD/YYYY" /></div>
              </div>
              <p className="text-xs text-gray-500 mt-3 mb-1">Type the name and phone number of each one told; the box on the form is ticked for you. Leave blank if not told.</p>
              <div className="grid md:grid-cols-2 gap-3">
                {NOTIFY.map(([k, l]) => (
                  <div key={k}><Label className="text-xs">{l}</Label><Input value={data.notified[k]} onChange={(e) => set("notified", { ...data.notified, [k]: e.target.value })} /></div>
                ))}
              </div>
            </SectionCard>

            <Button onClick={download} disabled={busy}><Download className="w-4 h-4 mr-2" />{busy ? "Working..." : "Download LIC 624 (PDF)"}</Button>
          </>
        )}
      </div>
    </div>
  );
}
