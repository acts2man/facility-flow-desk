import { jsPDF } from "jspdf";
import { format, differenceInDays, subDays } from "date-fns";

/**
 * Calculate aging buckets from statement data
 */
function calculateAging(ledgerRows, endingBalance) {
  const today = new Date();
  let current = 0, days1_30 = 0, days31_60 = 0, days61_90 = 0, days90plus = 0;

  // Group invoices by age
  for (const row of ledgerRows) {
    if (row.type === "invoice") {
      const invoiceDate = new Date(row.date);
      const daysOld = differenceInDays(today, invoiceDate);
      const invoiceAmount = row.amount;

      if (daysOld <= 0) current += invoiceAmount;
      else if (daysOld <= 30) days1_30 += invoiceAmount;
      else if (daysOld <= 60) days31_60 += invoiceAmount;
      else if (daysOld <= 90) days61_90 += invoiceAmount;
      else days90plus += invoiceAmount;
    }
  }

  return {
    current: Math.max(0, current),
    days1_30: Math.max(0, days1_30),
    days31_60: Math.max(0, days31_60),
    days61_90: Math.max(0, days61_90),
    days90plus: Math.max(0, days90plus),
  };
}

/**
 * Generate PDF statement from statement data
 * Matches professional statement design with facility header, aging table, and detailed ledger
 */
export function generateStatementPdf({
  resident,
  selectedPayer,
  dateRange,
  openingBalance,
  totalCharges,
  totalPayments,
  totalAdjustments,
  endingBalance,
  ledgerRows,
  facilityName = "Care Facility",
  facilityAddress = "Mailing Address",
  facilityEmail = "contact@facility.com",
  globalBookkeepingEmail = "bookkeeping.department02@gmail.com",
}) {
  // Generate statement number from resident ID hash
  const statementNum = Math.abs(resident?.id.split("").reduce((a, c) => a + c.charCodeAt(0), 0) % 10000).toString().padStart(4, "0");

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "letter",
  });

  const pageHeight = doc.internal.pageSize.getHeight();
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 12;
  const contentWidth = pageWidth - 2 * margin;
  let yPos = margin;

  // Strip hashtag and number from facility name (e.g., "#23 Vita Bella" → "Vita Bella")
  const cleanFacilityName = facilityName.replace(/^#\d+\s+/, '');

  // Helper function to add new page if needed
  function checkPageBreak(spaceNeeded) {
    doc.setFontSize(9);
    doc.setFont(undefined, "normal");
    const aging = calculateAging(ledgerRows, endingBalance);
    const agingText = [
      `Current Due: $${aging.current.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
      `1-30 Days Past Due: $${aging.days1_30.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
      `31-60 Days Past Due: $${aging.days31_60.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
      `61-90 Days Past Due: $${aging.days61_90.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
      `90+ Days Past Due: $${aging.days90plus.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
      `Amount Due: $${endingBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    ];
    let headerY = 8;
    agingText.forEach((text) => {
      doc.text(text, pageWidth - 60, headerY, { fontSize: 8 });
      headerY += 4;
    });
  }



  // FACILITY HEADER SECTION
  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text(cleanFacilityName, margin, yPos);
  yPos += 5;

  doc.setFontSize(9);
  doc.setFont(undefined, "normal");
  doc.text(facilityAddress, margin, yPos);
  yPos += 4;
  doc.text(facilityEmail, margin, yPos);
  yPos += 3;
  doc.text(globalBookkeepingEmail, margin, yPos);
  yPos += 8;

  // STATEMENT TITLE
  doc.setFontSize(24);
  doc.setFont(undefined, "bold");
  doc.text("Statement", margin, yPos);
  yPos += 12;

  // RECIPIENT & STATEMENT INFO BOX
  doc.setFontSize(10);
  doc.setFont(undefined, "normal");
  doc.text("TO", margin, yPos);
  yPos += 5;

  doc.setFont(undefined, "bold");
  doc.text(
    `${resident?.first_name} ${resident?.last_name}${
      selectedPayer?.label ? ` (${selectedPayer.label})` : ""
    }`,
    margin,
    yPos
  );
  yPos += 4;

  doc.setFont(undefined, "normal");
  const payerLabel = selectedPayer?.label || "All Payers";
  doc.text(payerLabel, margin, yPos);
  yPos += 8;

  // Right-aligned statement info
  const infoX = margin + contentWidth - 50;
  doc.setFont(undefined, "bold");
  doc.setFontSize(9);
  doc.text("STATEMENT NO.", infoX, yPos);
  doc.setFont(undefined, "normal");
  doc.text(statementNum, infoX + 35, yPos);
  yPos += 4;

  doc.setFont(undefined, "bold");
  doc.text("DATE", infoX, yPos);
  doc.setFont(undefined, "normal");
  doc.text(format(new Date(), "MM/dd/yyyy"), infoX + 35, yPos);
  yPos += 4;

  doc.setFont(undefined, "bold");
  doc.text("TOTAL DUE", infoX, yPos);
  doc.setFont(undefined, "bold");
  doc.setTextColor(200, 0, 0);
  doc.text(
    `$${endingBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    infoX + 35,
    yPos
  );
  doc.setTextColor(0, 0, 0);
  yPos += 6;

  // LEDGER TABLE HEADER
  doc.setFont(undefined, "bold");
  doc.setFillColor(200, 200, 200);
  const headerY = yPos;
  doc.rect(margin, yPos - 3, contentWidth, 6, "F");

  doc.setFontSize(9);
  doc.text("DATE", margin + 2, yPos);
  doc.text("DESCRIPTION", margin + 28, yPos);
  doc.text("INVOICE AMOUNT", margin + contentWidth - 70, yPos, { align: "right" });
  doc.text("PAYMENT", margin + contentWidth - 35, yPos, { align: "right" });
  doc.text("BALANCE", margin + contentWidth - 5, yPos, { align: "right" });
  yPos += 7;

  // LEDGER ROWS
  doc.setFont(undefined, "normal");
  doc.setFontSize(8);

  for (const row of ledgerRows) {
    checkPageBreak(5);

    const dateStr = row.date ? format(new Date(row.date), "MM/dd/yyyy") : "—";
    const descStr = (row.description || "—").padStart(2);

    let amountStr = "";
    let paymentStr = "";

    if (row.type === "invoice") {
      amountStr = row.amount.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        style: "currency",
        currency: "USD",
      });
    } else if (row.type === "returned") {
      // Returned check — shown as a negative reversal in the Payment column so
      // the customer sees why their balance did not go down. It does not move
      // the running balance (row.amount is 0) and is not a payment applied.
      paymentStr = "-" + Math.abs(row.returnedAmount || 0).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        style: "currency",
        currency: "USD",
      });
    } else if (
      row.type === "payment" ||
      row.type === "credit_memo" ||
      row.type === "write_off"
    ) {
      paymentStr = Math.abs(row.amount).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        style: "currency",
        currency: "USD",
      });
    }

    const balanceStr = `$${Math.abs(row.balance || 0).toLocaleString("en-US", {
      minimumFractionDigits: 2,
    })}`;

    doc.text(dateStr, margin + 2, yPos);
    doc.text(descStr, margin + 28, yPos);
    doc.text(amountStr, margin + contentWidth - 70, yPos, { align: "right" });
    doc.text(paymentStr, margin + contentWidth - 35, yPos, { align: "right" });
    doc.text(balanceStr, margin + contentWidth - 5, yPos, { align: "right" });

    yPos += 4;
  }

  yPos += 3;

  // AGING TABLE
  const aging = calculateAging(ledgerRows, endingBalance);
  doc.setFont(undefined, "bold");
  doc.setFillColor(200, 200, 200);
  doc.rect(margin, yPos - 3, contentWidth, 6, "F");

  doc.setFontSize(9);
  doc.setFont(undefined, "normal");
  doc.text("Current Due", margin + 2, yPos);
  doc.text("1-30 Days Past Due", margin + 30, yPos);
  doc.text("31-60 Days Past Due", margin + 60, yPos);
  doc.text("61-90 Days Past Due", margin + 90, yPos);
  doc.text("90+ Days Past Due", margin + 120, yPos);
  doc.setFont(undefined, "bold");
  doc.text("Amount Due", margin + contentWidth - 25, yPos);
  yPos += 7;

  doc.setFont(undefined, "normal");
  doc.text(
    `$${aging.current.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    margin + 2,
    yPos
  );
  doc.text(
    `$${aging.days1_30.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    margin + 30,
    yPos
  );
  doc.text(
    `$${aging.days31_60.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    margin + 60,
    yPos
  );
  doc.text(
    `$${aging.days61_90.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    margin + 90,
    yPos
  );
  doc.text(
    `$${aging.days90plus.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    margin + 120,
    yPos
  );

  doc.setFont(undefined, "bold");
  doc.setTextColor(200, 0, 0);
  doc.text(
    `$${endingBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    margin + contentWidth - 25,
    yPos
  );
  doc.setTextColor(0, 0, 0);

  yPos += 6;

  return doc;
}

/**
 * Trigger PDF download
 */
export function downloadStatement(pdf, resident) {
  const filename = `Statement_${resident?.last_name || "Resident"}_${format(
    new Date(),
    "yyyy-MM-dd"
  )}.pdf`;
  pdf.save(filename);
}