import React from "react";
import { format, parseISO } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";

// On-screen Resident Account Statement — mirrors the PDF layout, GROUPED BY HOME.
// Each home section has its own Charges, Payments Received, Outstanding-by-Month,
// and subtotal; a single combined Balance Summary sits at the bottom. Rendered
// from the same buildAccountStatement view model so screen and PDF always agree.

// Palette (matches statementPdfGenerator.js / the approved reference design).
const TEAL = "#2c6e6a";
const AMBER = "#b7791f";
const GREY = "#6b7280";
const NAVY = "#1f3a52";
const RED = "#b02a2a";
const PURPLE = "#5b4a8b";
const STATUS_COLOR = { Paid: TEAL, Partial: AMBER, Open: GREY, "Written off": PURPLE };

const usd = (n) =>
  "$" + Math.abs(Number(n || 0)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtShort(str) {
  if (!str) return "—";
  try {
    const d = parseISO(String(str));
    return isNaN(d.getTime()) ? "—" : format(d, "MM/dd/yyyy");
  } catch {
    return "—";
  }
}

function Section({ section, showHeader }) {
  return (
    <div className="space-y-4">
      {showHeader && (
        <div className="flex items-baseline justify-between border-l-4 pl-2" style={{ borderColor: NAVY }}>
          <h3 className="text-sm font-bold" style={{ color: NAVY }}>
            {section.homeName || section.displayName}
          </h3>
          <span className="text-[11px]" style={{ color: GREY }}>{section.accountLabel}</span>
        </div>
      )}

      {/* Charges */}
      <div>
        <h4 className="text-sm font-bold mb-2" style={{ color: NAVY }}>Charges</h4>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr style={{ backgroundColor: NAVY, color: "#fff" }}>
                <th className="text-left px-3 py-2 font-semibold">Date</th>
                <th className="text-left px-3 py-2 font-semibold">Invoice</th>
                <th className="text-left px-3 py-2 font-semibold">Description</th>
                <th className="text-left px-3 py-2 font-semibold">Status</th>
                <th className="text-right px-3 py-2 font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {section.charges.map((row, i) => (
                <tr key={row.id || i} className={i % 2 === 1 ? "bg-[#eef2f4]" : ""}>
                  <td className="px-3 py-2 whitespace-nowrap">{fmtShort(row.date)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{row.number || "—"}</td>
                  <td className="px-3 py-2">{row.description}</td>
                  <td className="px-3 py-2 font-semibold" style={{ color: STATUS_COLOR[row.status] || GREY }}>
                    {row.status}
                  </td>
                  <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{usd(row.amount)}</td>
                </tr>
              ))}
              <tr style={{ borderTop: `2px solid ${NAVY}` }}>
                <td colSpan={3} />
                <td className="px-3 py-2 text-right font-bold">Total Charges</td>
                <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap">
                  {usd(section.subtotal.totalCharges)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Payments Received */}
      <div>
        <h4 className="text-sm font-bold mb-2" style={{ color: NAVY }}>Payments Received</h4>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr style={{ backgroundColor: TEAL, color: "#fff" }}>
                <th className="text-left px-3 py-2 font-semibold">Date</th>
                <th className="text-left px-3 py-2 font-semibold">Reference</th>
                <th className="text-left px-3 py-2 font-semibold">Applied To</th>
                <th className="text-right px-3 py-2 font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {section.payments.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-3 py-3 text-center text-muted-foreground">No payments received.</td>
                </tr>
              )}
              {section.payments.map((row, i) =>
                row.returned ? (
                  <tr key={row.id || i} className="bg-[#fbeeee] italic" style={{ color: RED }}>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtShort(row.date)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{row.reference}</td>
                    <td className="px-3 py-2">{`${row.appliedTo} — Returned unpaid ${fmtShort(row.returnedDate)}`}</td>
                    <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                      {`(–${usd(row.amount).replace(/^\$/, "")})`}
                    </td>
                  </tr>
                ) : (
                  <tr key={row.id || i} className={i % 2 === 1 ? "bg-[#eef2f4]" : ""}>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtShort(row.date)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{row.reference}</td>
                    <td className="px-3 py-2">{row.appliedTo}</td>
                    <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{usd(row.amount)}</td>
                  </tr>
                ),
              )}
              <tr style={{ borderTop: `2px solid ${TEAL}` }}>
                <td colSpan={2} />
                <td className="px-3 py-2 text-right font-bold">Total Payments Applied</td>
                <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap">
                  {usd(section.subtotal.totalPaymentsApplied)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Credits & Write-offs — only when this home has any. A written-off part
          of an invoice is not owed, so it is shown and taken off the balance. */}
      {section.adjustments?.length > 0 && (
        <div>
          <h4 className="text-sm font-bold mb-2" style={{ color: NAVY }}>Credits &amp; Write-offs</h4>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ backgroundColor: PURPLE, color: "#fff" }}>
                  <th className="text-left px-3 py-2 font-semibold">Invoice</th>
                  <th className="text-left px-3 py-2 font-semibold">Type</th>
                  <th className="text-left px-3 py-2 font-semibold">Applied To</th>
                  <th className="text-right px-3 py-2 font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody>
                {section.adjustments.map((row, i) => (
                  <tr key={row.id || i} className={i % 2 === 1 ? "bg-[#eef2f4]" : ""}>
                    <td className="px-3 py-2 whitespace-nowrap">{row.number || "—"}</td>
                    <td className="px-3 py-2">{row.label}</td>
                    <td className="px-3 py-2">{row.appliedTo}</td>
                    <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{usd(row.amount)}</td>
                  </tr>
                ))}
                <tr style={{ borderTop: `2px solid ${PURPLE}` }}>
                  <td colSpan={2} />
                  <td className="px-3 py-2 text-right font-bold">Total Credits &amp; Write-offs</td>
                  <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap">
                    {usd(section.subtotal.totalAdjustments)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Outstanding by month (this home) */}
      {section.outstanding.length > 0 && (
        <div>
          <h4 className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: GREY }}>
            Outstanding by Month
          </h4>
          <ul className="text-xs max-w-md">
            {section.outstanding.map((row, i) => (
              <li key={i} className="flex justify-between items-baseline py-1.5 border-b border-[#d0d7dd]">
                <span>
                  {row.label || row.month}
                  {row.note && <span className="ml-1.5 text-[10px]" style={{ color: GREY }}>({row.note})</span>}
                </span>
                <span className="font-mono">{usd(row.balance)}</span>
              </li>
            ))}
            <li className="flex justify-between items-baseline py-1.5 font-bold">
              <span>Home Balance</span>
              <span className="font-mono">{usd(section.subtotal.balance)}</span>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}

export default function StatementLedger({ statement, isLoading }) {
  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex justify-center py-8">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  const sections = statement?.sections || [];
  const totals = statement?.totals || {};
  const multiHome = sections.length > 1;
  const hasActivity = sections.some((s) => s.charges.length || s.payments.length || s.adjustments?.length);

  if (!hasActivity) {
    return (
      <Card>
        <CardContent className="text-center py-8">
          <p className="text-sm text-muted-foreground">No activity for the selected filters.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-8">
        {sections.map((section) => (
          <Section
            key={section.facilityId || "none"}
            section={section}
            showHeader={multiHome || !!section.homeName}
          />
        ))}

        {/* Combined Balance Summary */}
        <div className="text-xs max-w-md ml-auto">
          <div className="flex justify-between py-1.5 border-b border-[#d0d7dd]">
            <span>Total Charges</span>
            <span className="font-mono">{usd(totals.totalCharges)}</span>
          </div>
          <div className="flex justify-between py-1.5 border-b border-[#d0d7dd]">
            <span>Total Payments Applied</span>
            <span className="font-mono">– {usd(totals.totalPaymentsApplied)}</span>
          </div>
          {Number(totals.totalCredits || 0) > 0 && (
            <div className="flex justify-between py-1.5 border-b border-[#d0d7dd]">
              <span>Credits</span>
              <span className="font-mono">– {usd(totals.totalCredits)}</span>
            </div>
          )}
          {Number(totals.totalWriteOffs || 0) > 0 && (
            <div className="flex justify-between py-1.5 border-b border-[#d0d7dd]">
              <span>Write-offs</span>
              <span className="font-mono">– {usd(totals.totalWriteOffs)}</span>
            </div>
          )}
          <div
            className="flex justify-between items-center px-3 py-2 mt-2 font-bold text-white"
            style={{ backgroundColor: RED }}
          >
            <span>Balance Due</span>
            <span className="font-mono">{usd(totals.balanceDue)}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
