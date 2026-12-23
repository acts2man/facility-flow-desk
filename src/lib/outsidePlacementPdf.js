import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { FEE_PLANS, money, partnerAddress } from "@/lib/outsidePlacements";

// Outside placement bill / payment receipt PDF (browser-side jsPDF, same approach as payoutStatementPdf.js).
// Display only: no fetching, no writes. Built from the rows the overview returned.
// There is no card pay link: Sacramento Senior Placement LLC has no Stripe account, so the bill prints the company's
// remit-to (check) instructions.

const fmt = (iso) => {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${m}/${d}/${y}`;
};

function header(doc, company, title) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(company?.name || "Sacramento Senior Placement LLC", 40, 54);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const lines = [company?.address, [company?.phone, company?.email].filter(Boolean).join("  ·  ")].filter(Boolean);
  lines.forEach((l, i) => doc.text(String(l), 40, 70 + i * 12));
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.text(title, 572, 54, { align: "right" });
}

/** Bill PDF for one installment. */
export function buildBillPdf({ bill, placement, partner, company, allBills = [] }) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  header(doc, company, "INVOICE");

  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  const meta = [
    ["Invoice #", bill.number],
    ["Invoice date", fmt(bill.bill_date)],
    ["Due date", fmt(bill.due_date)],
    ["Late after", fmt(bill.late_after)],
  ];
  meta.forEach(([k, v], i) => {
    doc.setFont("helvetica", "bold");
    doc.text(k, 400, 90 + i * 14);
    doc.setFont("helvetica", "normal");
    doc.text(String(v || ""), 572, 90 + i * 14, { align: "right" });
  });

  doc.setFont("helvetica", "bold");
  doc.text("Bill to", 40, 120);
  doc.setFont("helvetica", "normal");
  const billTo = [partner?.name, partnerAddress(partner), partner?.billing_email || partner?.email, partner?.phone]
    .filter(Boolean);
  billTo.forEach((l, i) => doc.text(String(l), 40, 134 + i * 12));

  const plan = FEE_PLANS[placement?.fee_plan];
  const ofN = allBills.filter((b) => b.placement_id === bill.placement_id && b.status !== "void").length;
  autoTable(doc, {
    startY: 200,
    head: [["Description", "Amount"]],
    body: [[
      `Placement fee - ${placement?.resident_name || ""}\n`
        + `Move-in ${fmt(placement?.move_in_date)}  ·  monthly rate ${money(placement?.monthly_rate)}  ·  `
        + `total placement fee ${money(placement?.fee_amount)}\n`
        + `${bill.label || `Installment ${bill.installment_no}`}${ofN > 1 ? ` (${bill.installment_no} of ${ofN})` : ""}`
        + `${plan ? `  ·  ${plan.label}` : ""}`,
      money(bill.amount),
    ]],
    styles: { fontSize: 10, cellPadding: 6 },
    headStyles: { fillColor: [28, 33, 40] },
    columnStyles: { 1: { halign: "right", cellWidth: 110 } },
    margin: { left: 40, right: 40 },
  });

  let y = doc.lastAutoTable.finalY + 16;
  const totals = [["Amount", money(bill.amount)], ["Paid", money(bill.amount_paid)], ["Balance due", money(bill.balance)]];
  totals.forEach(([k, v], i) => {
    doc.setFont("helvetica", i === 2 ? "bold" : "normal");
    doc.text(k, 440, y + i * 14);
    doc.text(v, 572, y + i * 14, { align: "right" });
  });
  y += 60;

  doc.setFont("helvetica", "bold");
  doc.text("How to pay", 40, y);
  doc.setFont("helvetica", "normal");
  const pay = [
    `Make checks payable to ${company?.remit_to_name || company?.name || "Sacramento Senior Placement LLC"}.`,
    company?.remit_to_address ? `Mail to: ${company.remit_to_address}` : null,
    company?.remit_instructions || "Please include the invoice number on your check.",
    "Payment terms are set by the placement agreement on file.",
  ].filter(Boolean);
  pay.forEach((l, i) => doc.text(doc.splitTextToSize(String(l), 530), 40, y + 14 + i * 14));
  return doc;
}

/** Receipt for one recorded payment. */
export function buildReceiptPdf({ payment, bill, placement, partner, company }) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  header(doc, company, "RECEIPT");
  doc.setFontSize(10);
  doc.setFont("helvetica", "bold");
  doc.text("Received from", 40, 120);
  doc.setFont("helvetica", "normal");
  [partner?.name, partnerAddress(partner)].filter(Boolean).forEach((l, i) => doc.text(String(l), 40, 134 + i * 12));
  autoTable(doc, {
    startY: 180,
    head: [["Date", "Invoice #", "For", "Method", "Reference", "Amount"]],
    body: [[
      fmt(payment.paid_on), bill?.number || "", `Placement fee - ${placement?.resident_name || ""}`,
      payment.method, payment.reference || "", money(payment.amount),
    ]],
    styles: { fontSize: 10, cellPadding: 6 },
    headStyles: { fillColor: [28, 33, 40] },
    columnStyles: { 5: { halign: "right" } },
    margin: { left: 40, right: 40 },
  });
  const y = doc.lastAutoTable.finalY + 20;
  doc.text(`Balance remaining on invoice ${bill?.number || ""}: ${money(bill?.balance)}`, 40, y);
  doc.text("Thank you.", 40, y + 18);
  return doc;
}
