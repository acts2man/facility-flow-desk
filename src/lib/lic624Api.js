// Loads what the LIC 624 needs from the CRM and builds / downloads the PDF. Read-only: nothing here writes a row,
// and nothing is sent anywhere.
import { base44 } from "@/api/base44Client";
import { incidentResidentIds } from "@/lib/incidentReports";
import { buildLic624Data } from "@/lib/lic624";
import { fetchLic624Template, fillLic624 } from "@/lib/lic624Pdf";
import { todayLA } from "@/lib/dateLA";

export async function loadResidents(ids) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return [];
  const rows = await base44.entities.Resident.filter({ id: { $in: list } }, null, list.length);
  // keep the report's own order (main resident first)
  return list.map((id) => rows.find((r) => String(r.id) === String(id))).filter(Boolean);
}

/** The home an incident belongs to: its care_home row's facility, else the main resident's active placement. */
export async function facilityForIncident(incident, residents) {
  if (incident?.care_home_id) {
    const ch = (await base44.entities.CareHome.filter({ id: incident.care_home_id }))[0];
    if (ch?.facility_id) return (await base44.entities.Facility.filter({ id: ch.facility_id }))[0] || null;
  }
  const rid = residents?.[0]?.id;
  if (!rid) return null;
  const a = (await base44.entities.Assignment.filter({ resident_id: rid, status: "active" }))[0];
  const bed = a && (await base44.entities.Bed.filter({ id: a.bed_id }))[0];
  const room = bed && (await base44.entities.Room.filter({ id: bed.room_id }))[0];
  return room ? (await base44.entities.Facility.filter({ id: room.facility_id }))[0] || null : null;
}

export async function dataForIncident(incident) {
  const residents = await loadResidents(incidentResidentIds(incident));
  const facility = await facilityForIncident(incident, residents);
  return { data: buildLic624Data({ incident, facility, residents, today: todayLA() }), facility, residents };
}

export async function pdfBytes(data) {
  return fillLic624(await fetchLic624Template(), data);
}

export function openOrDownload(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export const lic624Filename = (data) => {
  const who = (data.residents?.[0]?.name || "blank").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `LIC-624-${who}-${(data.residents?.[0]?.dateOccurred || todayLA()).replace(/\//g, "-")}.pdf`;
};

/** One click from a saved report: load, fill, download. */
export async function downloadLic624ForIncident(incident) {
  const { data } = await dataForIncident(incident);
  openOrDownload(await pdfBytes(data), lic624Filename(data));
}
