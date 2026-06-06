import { differenceInDays, parseISO, format } from "date-fns";

export function formatCurrency(amount) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount || 0);
}

export function getAgingBucket(dueDateStr) {
  if (!dueDateStr) return "current";
  try {
    const days = differenceInDays(new Date(), parseISO(dueDateStr));
    if (days <= 0) return "current";
    if (days <= 30) return "0-30";
    if (days <= 60) return "31-60";
    if (days <= 90) return "61-90";
    if (days <= 120) return "91-120";
    return "120+";
  } catch {
    return "current";
  }
}

export function getDaysOverdue(dueDateStr) {
  if (!dueDateStr) return 0;
  try {
    return Math.max(0, differenceInDays(new Date(), parseISO(dueDateStr)));
  } catch {
    return 0;
  }
}

export function safeFormat(dateStr, fmt = "MMM d, yyyy") {
  if (!dateStr) return "—";
  try {
    return format(parseISO(dateStr), fmt);
  } catch {
    return dateStr;
  }
}

export function exportToCSV(data, filename) {
  if (!data || data.length === 0) return;
  const headers = Object.keys(data[0]);
  const rows = data.map(row =>
    headers.map(h => {
      const val = row[h] ?? "";
      const str = String(val);
      return str.includes(",") || str.includes('"') || str.includes("\n")
        ? `"${str.replace(/"/g, '""')}"`
        : str;
    }).join(",")
  );
  const csv = [headers.join(","), ...rows].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function generateUID() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}