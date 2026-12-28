// Packet details dialog: the responsible party and the choices staff can tick before the admission forms are made.
// The rules are the server's own, imported so the screen and the function can never disagree:
// supabase/functions/_shared/admissionPacketDetails.ts. Nothing here is saved; the answers only fill the documents.
import {
  validatePacketDetails, responsiblePartyFromResident, ADL_ITEMS, CAPACITY_OPTIONS,
} from "../../supabase/functions/_shared/admissionPacketDetails.ts";

export { ADL_ITEMS, CAPACITY_OPTIONS, responsiblePartyFromResident };

// The forms this step has something to say about. The rate form asks its own questions.
const DETAIL_FORMS = ["lic_604", "admissions_addendum", "fee_schedule", "house_rules"];
export const needsPacketDetails = (forms) => (forms || []).some((f) => DETAIL_FORMS.includes(f));

/** CRM room type -> the form's choice; "" when it is not set. */
export function roomChoice(roomType) {
  if (roomType === "private") return "single";
  return roomType === "shared_male" || roomType === "shared_female" ? "double" : "";
}

export function emptyPacketDetails({ responsible_party, room_type } = {}) {
  return {
    responsible_party: { name: "", relationship: "", phone: "", email: "", address: "", ...(responsible_party || {}) },
    room_type: room_type || "",
    adl: [],
    adl_other: "",
    other_meals: "",
    bedside_care: false,
    inventory: "",
    capacity: "",
    capacity_other: "",
    notices_email: "",
    notices_address: "",
  };
}

/** What is sent. `withChoices` false = only the responsible party; every choice stays blank for the overseer. */
export function toPacketDetailsPayload(state, withChoices) {
  if (!withChoices) return { responsible_party: state.responsible_party };
  return {
    ...state,
    room_type: state.room_type || null,
    inventory: state.inventory || null,
    capacity: state.capacity || null,
    adl_other: state.adl.includes("other") ? state.adl_other : "",
    capacity_other: state.capacity === "other" ? state.capacity_other : "",
  };
}

export const packetDetailsErrors = (state, withChoices) => validatePacketDetails(toPacketDetailsPayload(state, withChoices));

/** Everything the person still has to write in by hand, from the generated results. */
export const packetWarnings = (results, labels = {}) =>
  (results || []).flatMap((r) => (r.warnings || []).map((w) => `${labels[r.form] || r.form}: ${w}`));
