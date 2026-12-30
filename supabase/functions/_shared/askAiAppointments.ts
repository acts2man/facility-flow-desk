// Ask AI: prepare a resident appointment (PCP & Transportation tab). PURE helpers. Nothing here saves anything.
// The card the person sees is built from the same answers the tab's own form asks. The write happens in the browser on Confirm,
// through the tab's own save path, as the signed-in person. Charging a resident is never done from chat.
import { isDateString, isTimeString, pacificNow } from "./askAiActions.ts";

export const VISIT_TYPES = ["pcp", "specialist", "dentist", "dmv", "social_security", "other"] as const;
const VISIT_LABEL: Record<string, string> = {
  pcp: "Primary care doctor (PCP)", specialist: "Specialist / other doctor", dentist: "Dentist", dmv: "DMV",
  social_security: "Social Security office", other: "Other",
};

export type ResidentHit = { id: string; name: string; status: string; home: string | null; pcp: { name: string | null; address: string | null; phone: string | null } };
export type DriverRow = { id: string; driver_key: string; display_name: string; is_write_in: boolean; active: boolean };

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/** Pick the one resident the typed name means. Several matches (or none) never guess. */
export function pickResident(hits: ResidentHit[]): { status: "one"; resident: ResidentHit } | { status: "many"; options: ResidentHit[] } | { status: "none" } {
  if (hits.length === 0) return { status: "none" };
  if (hits.length === 1) return { status: "one", resident: hits[0] };
  const active = hits.filter((h) => h.status === "active");
  if (active.length === 1) return { status: "one", resident: active[0] };
  return { status: "many", options: hits };
}

/** A listed driver whose name or key contains what was typed; otherwise the "Other (write in)" driver with that name. */
export function matchDriver(drivers: DriverRow[], typed: string): { driver: DriverRow; writeInName: string | null } | null {
  const t = norm(typed);
  if (!t) return null;
  const listed = drivers.filter((d) => d.active && !d.is_write_in);
  const hit = listed.find((d) => norm(d.display_name).includes(t) || norm(d.driver_key).includes(t) || t.includes(norm(d.driver_key)));
  if (hit) return { driver: hit, writeInName: null };
  const other = drivers.find((d) => d.is_write_in && d.active);
  return other ? { driver: other, writeInName: typed.trim().slice(0, 80) } : null;
}

const money = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

export function buildAppointmentProposal(
  input: any,
  resident: ResidentHit,
  drivers: DriverRow[],
  now: Date = new Date(),
): { error: string } | { form_needed: string } | { proposal: any } {
  const date = input?.date;
  const time = input?.time;
  if (!isDateString(date)) return { error: "I need the appointment date." };
  if (date < pacificNow(now).date) return { error: "That date is in the past. Ask which date they meant." };
  if (!isTimeString(time)) return { error: "I need the appointment time." };
  const visit = String(input?.visit_type || "");
  if (!(VISIT_TYPES as readonly string[]).includes(visit)) return { error: "I need to know what kind of visit it is (PCP, specialist, dentist, DMV, Social Security office or other)." };
  const detail = String(input?.visit_detail || "").trim().slice(0, 200);
  if ((visit === "other" || visit === "specialist") && !detail) return { error: "I need to know who or what the visit is for." };
  const transport = String(input?.transport || "");
  if (transport !== "driver" && transport !== "family") {
    return { form_needed: "Modivcare rides need more details (mobility, PCS), so open the resident's PCP & Transportation tab and use the form there." };
  }
  const charge = String(input?.charge_resident || "").toLowerCase();
  if (charge === "yes") return { form_needed: "Charging the resident is not done from chat. Open the resident's PCP & Transportation tab and answer the charge question on the form." };
  if (charge !== "no") return { error: "I need to know: are we charging the resident for this ride? (Ask yes or no.)" };

  const form: Record<string, unknown> = {
    appointment_date: date,
    appointment_time: time,
    status: "scheduled",
    appointment_category: visit === "pcp" || visit === "specialist" ? "medical" : "other",
    other_subtype: visit === "dentist" ? "dental" : visit === "dmv" ? "dmv" : visit === "social_security" ? "social_security" : visit === "other" ? "other" : "",
    other_subtype_text: visit === "other" ? detail : "",
    pcp_appointment_note: visit === "pcp" ? "PCP appointment" : visit === "specialist" ? detail : "",
    destination: visit === "pcp" ? (resident.pcp.name || "PCP") : visit === "specialist" || visit === "other" ? detail : VISIT_LABEL[visit],
    destination_address: visit === "pcp" ? (resident.pcp.address || "") : "",
    destination_phone: visit === "pcp" ? (resident.pcp.phone || "") : "",
    purpose: "",
    notes: "Added through Ask AI.",
    charge_resident: "no",
    charge_amount: "",
  };
  const lines = [
    `Resident: ${resident.name}${resident.home ? ` (${resident.home})` : ""}`,
    `When: ${date} at ${time} (Pacific time)`,
    `Visit: ${VISIT_LABEL[visit]}${detail && visit !== "pcp" ? ` - ${detail}` : ""}`,
  ];
  if (visit === "pcp" && resident.pcp.name) lines.push(`Doctor: ${resident.pcp.name}`);

  if (transport === "family") {
    Object.assign(form, { transport_type: "family", driver_id: "", driver_other_name: "", pay_driver: "", pay_amount: "" });
    lines.push("Ride: Family / responsible party takes them (reminder only)");
  } else {
    const m = matchDriver(drivers, String(input?.driver_name || ""));
    if (!m) return { error: "I need the driver's name (or say Modivcare or family)." };
    const pay = String(input?.pay_driver || "").toLowerCase();
    if (pay !== "yes" && pay !== "no") return { error: "I need to know: are we paying this driver? (yes or no, and how much if yes)" };
    const amount = money(input?.pay_amount);
    if (pay === "yes" && amount === null) return { error: "How much are we paying the driver? (more than $0)" };
    Object.assign(form, {
      transport_type: "private", driver_id: m.driver.id, driver_other_name: m.writeInName || "",
      pay_driver: pay, pay_amount: pay === "yes" ? String(amount) : "",
    });
    lines.push(`Driver: ${m.writeInName || m.driver.display_name}`);
    lines.push(`Paying the driver: ${pay === "yes" ? `Yes, $${amount!.toFixed(2)}` : "No"}`);
  }
  lines.push("Charge the resident: No");
  return {
    proposal: {
      type: "proposal", action: "resident_appointment_add",
      heading: "Add this appointment?",
      lines,
      args: { resident_id: resident.id, form },
      audit: { resident: resident.id, date, visit, transport },
    },
  };
}
