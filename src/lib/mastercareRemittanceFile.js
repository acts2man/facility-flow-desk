/**
 * Browser-side file reading for the MasterCare remittance import.
 *
 * Split out from mastercareRemittanceParse.js (which stays pure and
 * dependency-light) because this half needs FileReader + SheetJS. Both .csv
 * and .xlsx land in the SAME position-based parser — the sheet is read as a
 * matrix of cells (header:1), never as objects keyed by header name, because
 * the file's header row repeats and its "date" column actually holds the
 * resident label.
 */

import * as XLSX from "xlsx";
import { parseRemittanceMatrix, parseRemittanceText } from "@/lib/mastercareRemittanceParse";

const XLSX_EXTENSIONS = [".xlsx", ".xls", ".xlsm"];

export function isSpreadsheetFile(file) {
  const name = String(file?.name || "").toLowerCase();
  return XLSX_EXTENSIONS.some((ext) => name.endsWith(ext));
}

function readAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result);
    reader.onerror = () => reject(new Error(`Could not read ${file?.name || "the file"}.`));
    reader.readAsArrayBuffer(file);
  });
}

function readAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(String(e.target.result || ""));
    reader.onerror = () => reject(new Error(`Could not read ${file?.name || "the file"}.`));
    reader.readAsText(file);
  });
}

/**
 * Read a .csv / .xlsx remittance file and return the shared parse result
 * ({ rows, skipped, warnings, duplicateInFileCount }) plus the raw text when
 * the source was text (so the operator can see / edit it in the paste box).
 */
export async function readRemittanceFile(file) {
  if (!file) throw new Error("No file selected.");

  if (isSpreadsheetFile(file)) {
    const buffer = await readAsArrayBuffer(file);
    const wb = XLSX.read(buffer, { type: "array", cellDates: true });
    const sheetName = wb.SheetNames?.[0];
    if (!sheetName) throw new Error("That workbook has no sheets.");
    // header:1 -> array of arrays (positional). defval:"" keeps column
    // positions stable when a cell is empty. raw:false formats numbers/dates
    // to their displayed text; Date objects still arrive when cellDates hits.
    const matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
      header: 1,
      defval: "",
      raw: false,
      blankrows: true,
    });
    return { ...parseRemittanceMatrix(matrix), text: null, sheetName };
  }

  const text = await readAsText(file);
  return { ...parseRemittanceText(text), text, sheetName: null };
}
