// Auto-pay authorization letters (Document Generators).
//
// Two separate forms, same layout, wording copied from the letter the office
// used on Trello (Accounting board, "Auto Pay CC/Bank Authorization Letter"):
//   - card: Authorization Letter - Credit / Debit  (3% processing fee)
//   - bank: Authorization Letter - Bank Transfer   (1% processing fee)
//
// The generator fills only the resident's name and the home. Card numbers,
// bank name, account and routing numbers are NEVER typed into the CRM here:
// they print as blank lines for the payer to write in by hand.

export const AUTO_PAY_FORMS = {
  card: {
    docType: "autopay_card_authorization",
    title: "Authorization Letter - Credit / Debit",
    menuName: "Auto-Pay Authorization - Credit/Debit Card",
    feePercent: "3%",
    chargeWhat: "my credit/debit card",
    detailsWhat: "card details",
    chargedWhat: "my card is charged",
    bankLines: false,
  },
  bank: {
    docType: "autopay_bank_authorization",
    title: "Authorization Letter - Bank Transfer",
    menuName: "Auto-Pay Authorization - Bank Transfer",
    feePercent: "1%",
    chargeWhat: "my bank account",
    detailsWhat: "bank account details",
    chargedWhat: "my bank account is charged",
    bankLines: true,
  },
};

// Facility names on printed documents never carry the UI "#NN" prefix (CLAUDE.md rule 8).
export function cleanFacilityName(name) {
  return String(name || "").replace(/^#\d+\s*/, "").trim();
}

// The letter's body, as one string with two blanks the printout fills:
// one placeholder, {authorized} (who may charge). The "I, ____," part is printed before it.
export function letterBody(variant) {
  const f = AUTO_PAY_FORMS[variant];
  return (
    `hereby authorize {authorized} to charge ${f.chargeWhat} on my behalf for the purpose of paying my rent. ` +
    "This authorization is for processing payments for rent and any related fees as agreed upon. " +
    `I understand that these charges will be applied to the ${f.detailsWhat} I have provided directly to the facility. ` +
    `I understand and agree that a ${f.feePercent} processing fee will be applied to each transaction when ${f.chargedWhat}. ` +
    "This authorization will remain in effect until I provide written notice to revoke it."
  );
}

// Plain-text version for Copy / Download / Save. Never contains bank or card numbers.
export function autoPayText(variant, { residentName = "", authorizedParty = "", facility = "" } = {}) {
  const f = AUTO_PAY_FORMS[variant];
  const blank = "________________";
  const lines = [
    f.title.toUpperCase(),
    "",
    `To Whom It May Concern, I, ${residentName || blank}, ` +
      letterBody(variant).replace("{authorized}", authorizedParty || blank),
    "",
    `Name: ${residentName || blank}`,
    `Address: ${blank}`,
    `Phone Number: ${blank}`,
    `Authorized Facility: ${facility || blank}`,
  ];
  if (f.bankLines) {
    lines.push("", `Bank Name: ${blank}`, `Account number: ${blank}`, `Routing number: ${blank}`, "Circle Account type: Checking or Savings");
  }
  lines.push("", `Date: ${blank}`, "", `Signature: ${blank}`);
  return lines.join("\n");
}
