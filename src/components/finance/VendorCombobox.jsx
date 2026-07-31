import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Plus, Check } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";

// Shared, creatable vendor picker for the expense-coding forms.
//
// WHY: the coding forms used to store only free-text `vendor_name` and never
// populated `bank_transaction.payee_vendor_id` (the FK to `vendor`). Users
// re-typed names and spun up VendorRule rows just to reuse a payee. This
// component searches the real `vendor` table and, on select, hands BOTH the
// chosen vendor's id and its clean display name back to the caller so the save
// can set `payee_vendor_id` + `vendor_name` together. If the typed text matches
// no vendor, it offers a one-click "+ Add" that creates the vendor record and
// links it — no more orphan free text.
//
// This is additive: the import auto-match / vendor_rule flow is untouched.

const VENDORS_QUERY_KEY = ["vendors", "coding-combobox"];

// Clean display label. Prefer the human-facing name; fall back through the
// other name columns so a sparsely-filled row still renders something.
export function vendorLabel(v) {
  return (
    v?.display_name ||
    v?.name ||
    v?.legal_name ||
    v?.dba_name ||
    "Unnamed vendor"
  );
}

// Every searchable name field, lowercased, for client-side filtering.
function haystack(v) {
  return [v?.name, v?.display_name, v?.legal_name, v?.dba_name]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * VendorCombobox
 *
 * Props:
 *  - vendorId:   currently-linked vendor id (bank_transaction.payee_vendor_id), or null
 *  - vendorName: current free-text / display name (bank_transaction.vendor_name)
 *  - onSelect:   ({ payee_vendor_id, vendor_name }) => void — called on pick or create
 *  - hideContractors: when true (default), 1099 contractors (payee_type ===
 *      "1099_contractor") are excluded from the selectable list. In expense
 *      coding, contractors/caregivers are chosen via the Staff/Contractor field,
 *      not as AP vendors, so ~200 of them just clutter this picker. Real
 *      companies (vendor_corporate, other, and null/untyped rows) are kept.
 *      Pass false to show every active vendor (e.g. a general AP context).
 *  - disabled, className, inputClassName, buttonClassName, placeholder
 */
export default function VendorCombobox({
  vendorId,
  vendorName,
  onSelect,
  disabled,
  hideContractors = true,
  className = "",
  buttonClassName = "",
  placeholder = "Search or add a vendor…",
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef(null);

  // Active vendors only, alphabetical by display name (server sort, 229 rows —
  // a plain client-side filter is plenty fast).
  const { data: vendors = [] } = useQuery({
    queryKey: VENDORS_QUERY_KEY,
    queryFn: async () => {
      const all = await base44.entities.Vendor.list("display_name", 5000);
      return all
        .filter((v) => v.is_active !== false)
        .sort((a, b) => vendorLabel(a).localeCompare(vendorLabel(b)));
    },
  });

  // Close on outside click.
  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // `selected` resolves against the FULL fetched list, not the filtered one, so
  // a legacy transaction already linked to a now-hidden contractor still renders
  // that vendor's clean name on the trigger instead of blanking out.
  const selected = vendorId ? vendors.find((v) => v.id === vendorId) : null;
  const q = query.trim().toLowerCase();

  // The list the user can pick from. Contractors are hidden by default (they're
  // selected via the Staff/Contractor field in coding, not as AP vendors).
  const selectableVendors = useMemo(
    () =>
      hideContractors
        ? vendors.filter((v) => v.payee_type !== "1099_contractor")
        : vendors,
    [vendors, hideContractors],
  );

  const filtered = useMemo(() => {
    if (!q) return selectableVendors.slice(0, 50);
    return selectableVendors.filter((v) => haystack(v).includes(q)).slice(0, 50);
  }, [selectableVendors, q]);

  // Offer "+ Add" only when the typed text doesn't already exist as a vendor
  // name (any searchable field, case-insensitive).
  const exactExists = useMemo(
    () =>
      q.length > 0 &&
      vendors.some((v) =>
        [v.name, v.display_name, v.legal_name, v.dba_name]
          .filter(Boolean)
          .some((f) => f.toLowerCase() === q),
      ),
    [vendors, q],
  );
  const showCreate = q.length > 0 && !exactExists;

  const pick = (v) => {
    onSelect({ payee_vendor_id: v.id, vendor_name: vendorLabel(v) });
    setOpen(false);
    setQuery("");
  };

  const createVendor = useMutation({
    mutationFn: async (rawName) => {
      const name = rawName.trim();
      // Default new payees to "vendor_corporate" — the expense-coding context is
      // businesses (Costco, PG&E). Bookkeepers can reclassify (and add tax data)
      // on the Vendors page; this default keeps them OUT of 1099 reporting until
      // reviewed. is_active so the picker surfaces it immediately.
      const me = await base44.auth.me().catch(() => null);
      const payload = {
        // `name` is the vendor table's required NOT NULL column — must be set
        // or the insert fails ("null value in column \"name\" ... violates
        // not-null constraint"). Mirror it into display_name for the label.
        name,
        display_name: name,
        legal_name: name,
        payee_type: "vendor_corporate",
        is_active: true,
        created_at: new Date().toISOString(),
        created_by_user_id: me?.id || undefined,
      };
      const created = await base44.entities.Vendor.create(payload);
      // Best-effort audit trail, consistent with the Vendors page. Never block
      // the create on an audit-log failure.
      try {
        await base44.entities.VendorAuditLog.create({
          vendor_id: created.id,
          change_type: "other",
          old_value: "",
          new_value: JSON.stringify({ display_name: name, payee_type: "vendor_corporate" }),
          changed_by: me?.full_name || me?.email || "system",
          changed_at: new Date().toISOString(),
          notes: "Quick-created from expense coding vendor picker",
        });
      } catch (err) {
        console.warn("VendorAuditLog write failed (non-fatal):", err.message);
      }
      return created;
    },
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: VENDORS_QUERY_KEY });
      pick(created);
      toast({ title: "Vendor added", description: vendorLabel(created) });
    },
    onError: (err) =>
      toast({ title: "Could not add vendor", description: err.message, variant: "destructive" }),
  });

  // Trigger label: linked vendor's clean name > legacy free-text > placeholder.
  const triggerText = selected
    ? vendorLabel(selected)
    : vendorName
      ? vendorName
      : "Select vendor…";
  const triggerMuted = !selected && !vendorName;

  return (
    <div className={`relative ${className}`} ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`w-full flex items-center justify-between gap-2 border border-input rounded-md px-3 text-sm bg-background hover:bg-accent disabled:opacity-50 ${buttonClassName}`}
      >
        <span className={`truncate text-left ${triggerMuted ? "text-muted-foreground" : ""}`}>
          {triggerText}
        </span>
        <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full bg-popover border rounded-md shadow-lg">
          <div className="p-2 border-b">
            <Input
              autoFocus
              placeholder={placeholder}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-8"
            />
          </div>
          <div className="max-h-60 overflow-y-auto py-1">
            {filtered.map((v) => (
              <button
                type="button"
                key={v.id}
                onClick={() => pick(v)}
                className={`w-full text-left px-3 py-2 text-sm hover:bg-accent flex items-start gap-2 ${v.id === vendorId ? "bg-accent/50" : ""}`}
              >
                <Check className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${v.id === vendorId ? "opacity-100" : "opacity-0"}`} />
                <span className="min-w-0">
                  <span className="block font-medium truncate">{vendorLabel(v)}</span>
                  {v.legal_name && v.legal_name !== vendorLabel(v) && (
                    <span className="block text-xs text-muted-foreground truncate">{v.legal_name}</span>
                  )}
                </span>
              </button>
            ))}

            {filtered.length === 0 && !showCreate && (
              <div className="px-3 py-4 text-sm text-muted-foreground text-center">No matches</div>
            )}

            {showCreate && (
              <button
                type="button"
                disabled={createVendor.isPending}
                onClick={() => createVendor.mutate(query)}
                className="w-full text-left px-3 py-2 text-sm hover:bg-accent flex items-center gap-2 text-primary border-t disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {createVendor.isPending ? "Adding…" : `Add "${query.trim()}" as a new vendor`}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
