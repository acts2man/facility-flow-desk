import { useEffect } from "react";

// Phones only (mounted by the phone shell in Layout.jsx). A data table that
// is wider than the screen is shown as one card per row, each cell as
// "Column name: value", instead of a table you have to swipe sideways.
// Labels are copied from the table's own header. A table that fits the
// screen is left alone. Styles: src/styles/mobile.css (.phone-stack).
//
// A table that must stay a grid (a calendar, a board) opts out with
// data-phone-table="grid" on the table or any element around it.
const MIN_COLUMNS = 3;

function headerNames(table) {
  const names = [];
  const row = table.querySelector(":scope > thead > tr:last-child");
  if (!row) return names;
  for (const th of row.children) {
    const span = th.colSpan || 1;
    for (let i = 0; i < span; i++) names.push((th.textContent || "").trim());
  }
  return names;
}

export function labelCells(table) {
  const names = headerNames(table);
  for (const tr of table.querySelectorAll(":scope > tbody > tr, :scope > tfoot > tr")) {
    let col = 0;
    for (const td of tr.children) {
      const span = td.colSpan || 1;
      const name = span === 1 ? names[col] : "";
      if (name) {
        if (td.getAttribute("data-label") !== name) td.setAttribute("data-label", name);
      } else if (td.hasAttribute("data-label")) {
        td.removeAttribute("data-label");
      }
      col += span;
    }
  }
}

export function stackWideTables(root) {
  for (const table of root.querySelectorAll("table")) {
    const wrap = table.parentElement;
    if (!wrap || table.closest('[data-phone-table="grid"]')) continue;
    if (!wrap.classList.contains("phone-stack")) {
      if (headerNames(table).length < MIN_COLUMNS) continue;
      if (!(table.scrollWidth > wrap.clientWidth + 4 || table.scrollWidth > window.innerWidth)) continue;
      wrap.classList.add("phone-stack");
    }
    labelCells(table);
  }
}

export default function PhoneTableStacker() {
  useEffect(() => {
    const root = document.querySelector("main") || document.body;
    let frame = 0;
    const run = () => {
      frame = 0;
      stackWideTables(document.body);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };
    schedule();
    // Rows arrive after data loads, tabs mount new tables, and React may
    // re-set a wrapper's class: watch the page and the class attribute.
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", schedule);
    return () => {
      mo.disconnect();
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
