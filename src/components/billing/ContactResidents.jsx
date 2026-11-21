// ─────────────────────────────────────────────────────────────────────────────
// Billing Contacts Directory — the "Residents (N)" block on a contact card.
//
// DISPLAY AND EXPORT ONLY. It never writes a billing profile, never changes a
// contact, and has no say in who receives an invoice.
// ─────────────────────────────────────────────────────────────────────────────
import React, { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { ChevronDown, ChevronRight, Copy, Download, Users } from "lucide-react";
import { exportCSV } from "@/lib/reportExporters";
import {
  CSV_HEADERS,
  contactListText,
  csvRowsForContact,
  homesLine,
} from "@/lib/billingContactResidents";

// "CEPS-6 (Last name Letters F-Hi): POC Maria" -> "ceps-6-last-name-letters-f-hi-poc-maria"
export function csvFileSlug(name) {
  const slug = (name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "contact";
}

export default function ContactResidents({ contact, rows, showPast, onCopy }) {
  const [expanded, setExpanded] = useState(false);
  const homes = homesLine(rows);

  const downloadCsv = () =>
    exportCSV({
      filename: `residents-${csvFileSlug(contact.name)}`,
      headers: CSV_HEADERS,
      rows: csvRowsForContact(contact.name, rows),
    });

  return (
    <div className="pt-2 border-t mt-2">
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        aria-expanded={expanded}
        className="flex items-center gap-1.5 text-sm font-medium text-foreground hover:text-primary"
      >
        {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <Users className="w-3.5 h-3.5" />
        Residents ({rows.length})
      </button>

      {expanded && (
        <div className="mt-2 space-y-2">
          {rows.length === 0 ? (
            <p className="text-xs text-muted-foreground pl-5">
              {showPast
                ? "No residents are linked to this contact."
                : "No active residents are linked to this contact."}
            </p>
          ) : (
            <ul className="space-y-1 pl-5">
              {rows.map(r => (
                <li key={r.residentId} className="text-xs flex flex-wrap items-baseline gap-x-2">
                  <Link to={`/residents/${r.residentId}`} className="text-primary hover:underline font-medium">
                    {r.name}
                  </Link>
                  <span className="text-muted-foreground">{r.home}</span>
                  <span className="text-muted-foreground">·</span>
                  <span className={r.isActive ? "text-muted-foreground" : "text-amber-700"}>
                    {r.statusLabel}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <p className="text-xs text-muted-foreground pl-5">
            <span className="font-medium text-foreground">Homes:</span>{" "}
            {homes || "—"}
          </p>

          <div className="flex gap-2 pl-5">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => onCopy(contactListText(contact.name, rows))}
            >
              <Copy className="w-3 h-3 mr-1" />Copy list
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={downloadCsv}
              disabled={rows.length === 0}
            >
              <Download className="w-3 h-3 mr-1" />Download CSV
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
