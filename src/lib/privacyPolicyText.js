// The public Privacy Policy text, shown at /privacy (src/pages/PrivacyPolicy.jsx).
// This is the ONLY place the wording lives: edit it here and nothing else.
//
// Shape: each section has a `heading`, then any of
//   paragraphs: string[]  - normal paragraphs
//   intro:      string    - a lead-in sentence shown above the bullets
//   bullets:    string[]  - a bullet list
//   lines:      string[]  - short lines kept together (address / contact block)
// Change `effectiveDate` whenever the wording changes (section 9 promises that).

export const POLICY_TITLE = "PRIVACY POLICY — Sacramento Senior Care";
export const EFFECTIVE_DATE = "11/25/2026";

export const POLICY_SECTIONS = [
  {
    heading: "1. Who we are",
    paragraphs: [
      "Sacramento Senior Care provides consulting, billing and administrative services to licensed residential care facilities for the elderly in Sacramento County, California. This policy explains what information we handle in our internal management system, how we use it, and your choices.",
    ],
  },
  {
    heading: "2. Information we handle",
    bullets: [
      "Staff and contractor information: name, work email, role, sign-in activity, and records needed for scheduling and payments.",
      "Resident and responsible-party information: names, contact details, billing and payment information, and related administrative records needed to bill for and administer services.",
      "Business financial information: details of the bank accounts of the companies we manage (such as account name, last digits of the account number, balances and transactions), including information obtained through Plaid.",
      "Technical information: sign-in records, browser and device information, and security logs.",
      "Prospective resident and family information: name, date of birth, Medi-Cal case or member number, phone number and email address, provided to us when someone asks about care.",
    ],
  },
  {
    heading: "3. Bank connections through Plaid",
    paragraphs: [
      "We use Plaid Technologies, Inc. to connect to bank accounts of the companies we manage. When a connection is made, Plaid collects information from the bank as described in Plaid's End User Privacy Policy (https://plaid.com/legal/#end-user-privacy-policy). We receive account and transaction information. We do not see or store your bank login username or password. Bank-connection access tokens will be stored in encrypted form. We use this information only to record and reconcile company bank transactions in our accounting records. Connections can be reviewed or removed at my.plaid.com.",
    ],
  },
  {
    heading: "4. How we use information",
    paragraphs: [
      "To provide billing, accounting, payroll and administrative services; to reconcile bank transactions; to keep our systems secure; to meet legal obligations; and to communicate with staff, residents and responsible parties about services.",
    ],
  },
  {
    heading: "5. How we share information",
    intro: "We may share information with:",
    bullets: [
      "the facilities and companies we serve;",
      "service providers that help us run our systems (such as cloud hosting, database, email, payment and bank-connection providers), who may use it only to provide services to us;",
      "placement agencies we partner with. We may share the name, phone number and email address of prospective residents and their families with these agencies so they can contact them about care options. With the family's written permission, we may also share a date of birth and Medi-Cal number so the agency can submit an application for services; and",
      "when required by law.",
    ],
  },
  {
    heading: "6. Security",
    paragraphs: [
      "We use access controls and encrypted connections to protect information. When we connect a company bank account through Plaid, the Plaid access token is stored in encrypted form in a secure secret store that only our server-side systems can read, not browsers or users. No system is perfectly secure.",
    ],
  },
  {
    heading: "7. Retention",
    paragraphs: [
      "We keep each type of record only as long as the law, our contracts or our business require. Our internal Data Retention Policy sets a retention period for each type of record and is reviewed every year. At the end of that period we intend to delete the record or make it anonymous, unless the law or a legal hold requires us to keep it. Information obtained through Plaid is kept no longer than needed for our accounting records. Because the period depends on the type of record, we do not have a single deletion date.",
    ],
  },
  {
    heading: "8. Your choices",
    paragraphs: [
      "You may contact us to ask about, correct, or request deletion of your information. We will honor deletion requests unless the law requires us to keep the records.",
    ],
  },
  {
    heading: "9. Changes",
    paragraphs: [
      "We may update this policy and will change the effective date above when we do.",
    ],
  },
  {
    heading: "10. Contact",
    lines: [
      "Sacramento Senior Care",
      "7000 Franklin Blvd, Suite 140, Sacramento, CA 95823",
      "admin@inbox.sacseniorcarecrm.com",
      "916-538-6066",
    ],
  },
];
