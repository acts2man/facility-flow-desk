import { describe, it, expect } from "vitest";
import { mailboxSignatureHtml, signatureBlockHtml } from "../mailboxSignatures";
import { DEPARTMENT_EMAIL_CONFIG } from "../departmentEmailConfig";

const RESIDENT_SERVICES =
  "<div>Thank you,</div><div><br></div><div>Resident Services</div>" +
  "<div>(916) 538-6066 Office</div>";
const ACCOUNTING =
  "<div>Thank you,</div><div><br></div><div>Accounting Department</div>" +
  "<div>(916) 538-6066 Office</div>";

const USER_SIG = "<div>Someone's saved signature</div>";

describe("mailboxSignatureHtml — signature follows the From address", () => {
  it.each([
    ["residentservices@inbox.sacseniorcarecrm.com"],
    ["akerswell@inbox.sacseniorcarecrm.com"],
    ["AKerswell@Inbox.SacSeniorCareCRM.com "],
  ])("Resident Services block for %s", (from) => {
    expect(mailboxSignatureHtml(from, USER_SIG)).toBe(RESIDENT_SERVICES);
  });

  it.each([
    ["billing@sacseniorcarecrm.com"],
    ["billing@inbox.sacseniorcarecrm.com"],
    ["accounting@inbox.sacseniorcarecrm.com"],
    ["dmorales@inbox.sacseniorcarecrm.com"],
  ])("Accounting block for %s", (from) => {
    expect(mailboxSignatureHtml(from, USER_SIG)).toBe(ACCOUNTING);
  });

  it.each([
    ["senioradvisors@inbox.sacseniorcarecrm.com", "Senior Advisors"],
    ["placement@inbox.sacseniorcarecrm.com", "Senior Advisors"],
    ["admin@sacseniorcarecrm.com", "Admin"],
    ["admissions@sacseniorcarecrm.com", "Admissions Department"],
    ["support@sacseniorcarecrm.com", "Support Department"],
    ["records@sacseniorcarecrm.com", "Records Department"],
    ["management@sacseniorcarecrm.com", "Management"],
  ])("other department %s signs as %s", (from, name) => {
    expect(mailboxSignatureHtml(from, USER_SIG)).toBe(
      `<div>Thank you,</div><div><br></div><div>${name}</div>`
    );
  });

  it("an unnamed personal mailbox keeps the logged-in user's saved signature", () => {
    expect(mailboxSignatureHtml("njohnson@inbox.sacseniorcarecrm.com", USER_SIG)).toBe(USER_SIG);
    expect(mailboxSignatureHtml("njohnson@inbox.sacseniorcarecrm.com", "")).toBe("");
  });

  it("no department signature says 'Sacramento Senior Care', has an email address, or carries inline styles", () => {
    const addresses = Object.values(DEPARTMENT_EMAIL_CONFIG).map((c) => c.public_email);
    addresses.push("akerswell@inbox.sacseniorcarecrm.com", "dmorales@inbox.sacseniorcarecrm.com");
    for (const from of addresses) {
      const html = mailboxSignatureHtml(from, "<div>Sacramento Senior Care</div>");
      expect(html, from).not.toMatch(/Sacramento Senior Care/i);
      expect(html, from).not.toMatch(/@/);
      expect(html, from).not.toMatch(/style=|<font|color/i);
    }
  });
});

describe("signatureBlockHtml", () => {
  it("wraps the signature in the comms-signature block with a blank line above", () => {
    expect(signatureBlockHtml("<div>x</div>")).toBe(
      '<div><br></div><div class="comms-signature"><div>x</div></div>'
    );
  });
  it("is empty when there is no signature", () => {
    expect(signatureBlockHtml("")).toBe("");
    expect(signatureBlockHtml("   ")).toBe("");
  });
});

describe("hard-coded email sign-offs", () => {
  it("the MasterCare Outstanding Report email signs as the Accounting Department, not Sacramento Senior Care", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/pages/MastercareOutstandingReport.jsx", "utf8");
    expect(src).not.toMatch(/Thank you,<br>Sacramento Senior Care/);
    expect(src).toContain("Thank you,<br><br>Accounting Department<br>(916) 538-6066 Office");
  });

  it("no source file carries the retired Resident Services cell number", async () => {
    const { execSync } = await import("node:child_process");
    const hits = execSync("git grep -l -E '494[^0-9]{0,3}9033' -- src supabase/functions || true", { encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !f.includes("__tests__"));
    expect(hits).toEqual([]);
  });
});
