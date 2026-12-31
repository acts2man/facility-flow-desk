// Runs a CONFIRMED Ask AI compliance-date change as the signed-in person. Same write as "Update Date" on the Compliance tab:
// set the expiration date (and the status that goes with it) on the newest record, or add the first one. No scanned form here.
import { base44 } from "@/api/base44Client";
import { todayLA } from "@/lib/dateLA";

const ENTITY = { lic602: "LIC602Record", lic603: "LIC603Record", lic625: "LIC625Record" };

export function statusForDate(newDate, today) {
  const days = Math.round((Date.parse(newDate + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
  return days < 0 ? "expired" : days <= 30 ? "expiring_soon" : "active";
}

export async function runComplianceDate(args) {
  const entity = ENTITY[args?.form];
  if (!entity || !args?.resident_id || !/^\d{4}-\d{2}-\d{2}$/.test(args?.new_date || "")) throw new Error("That change is not complete.");
  const records = (await base44.entities[entity].filter({ resident_id: args.resident_id })) || [];
  const latest = [...records].sort((a, b) => new Date(b.created_date || b.created_at || 0) - new Date(a.created_date || a.created_at || 0))[0] || null;
  // The card showed what was on file. If someone changed it since, stop rather than overwrite it.
  if ((latest?.expiration_date || null) !== (args.old_date || null) || (latest?.id || null) !== (args.record_id || null)) {
    throw new Error("That date changed since the card was made. Ask me again so you see the current one.");
  }
  const status = statusForDate(args.new_date, todayLA());
  if (latest) return await base44.entities[entity].update(latest.id, { expiration_date: args.new_date, status });
  return await base44.entities[entity].create({ resident_id: args.resident_id, expiration_date: args.new_date, status });
}
