// What the Activation wizard tells the person when the admission catch-up
// (the triggerCatchUpOnProfileCreate edge function) fails after a billing
// profile was saved. Before this, the failure only went to the browser console
// and the wizard showed a normal "Activated" screen, so a missed first invoice
// could go unnoticed (old chat "Billing profile constraint error", 2026-11-20).
//
// Activation is NOT undone: the profile is saved and recurring billing is set.
// The notice only says the first (catch-up) invoice must be checked by hand.

export function catchUpFailureNotice({ payerLabel, isSecondary = false, errorMessage } = {}) {
  const which = isSecondary ? "secondary" : "primary";
  const payer = payerLabel ? ` (${payerLabel})` : "";
  const reason = errorMessage ? ` Error: ${String(errorMessage).slice(0, 200)}` : "";
  return {
    title: "Catch-up billing did not run",
    description:
      `The resident was activated and the ${which} billing profile${payer} is saved, ` +
      `but the first catch-up invoice was not created automatically. ` +
      `Check the resident's Billing tab and create the first invoice if one is due.${reason}`,
    variant: "destructive",
  };
}
