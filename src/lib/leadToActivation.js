// What the activation wizard copies from the lead card, so nobody picks the payer twice (owner ask 2026-12-28).
// Pure: no client, no network. The wizard only uses a value when its own box is still empty.
import { isCharity, isPrivatePayResident, isPrivatePayFull } from "./payerCanonical.js";

export function leadActivationPrefill(lead, payerAliases) {
  const out = {};
  if (!lead) return out;
  const aliases = Array.isArray(payerAliases) ? payerAliases : [];
  const primary = lead.payer_alias_id ? aliases.find((a) => a.id === lead.payer_alias_id) : null;
  if (primary) out.payer_alias_id = primary.id;
  const secondary = lead.secondary_payer_alias_id ? aliases.find((a) => a.id === lead.secondary_payer_alias_id) : null;
  if (secondary) {
    if (isCharity(secondary)) out.resident_portion_payer_type = "charity";
    else if (isPrivatePayResident(secondary) || isPrivatePayFull(secondary)) out.resident_portion_payer_type = "private_pay";
  }
  return out;
}
