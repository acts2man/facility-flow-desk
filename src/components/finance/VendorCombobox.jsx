import { listAll } from "@/lib/paginatedFetch";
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
 *      "1099_contractor") are kept out of the IDLE BROWSE LIST — in expense
 *      coding, contractors/caregivers are normally chosen via the
 *      Staff/Contractor field, and ~206 of them would bury the real companies
 *      (vendor_corporate, other, and null/untyped rows). They remain fully
 *      searchable: typing a query searches every active vendor regardless of
 *      payee_type. Pass false to also list them when idle.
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

  // Every vendor, active first then inactive, alphabetical within each (~243
  // rows — a plain client-side filter is plenty fast).
  //
  // TWO THINGS THIS DELIBERATELY DOES NOT DO:
  //
  //  1. It does not read `vendor.active`. The table carries BOTH `active` and
  //     `is_active` and they disagree on ~70 rows (171 vs 240 true), because
  //     only `is_active` has ever been written by the app — every vendor form,
  //     the Vendors page filter, and provisionVendorFromStaff all set
  //     `is_active`. `is_active` is therefore the ONLY activity flag in the UI;
  //     `active` is dead weight being renamed to `active_deprecated` by
  //     supabase/migrations/20260731000000_vendor_active_deprecated.sql.
  //
  //  2. It does not scope vendors to the transaction's llc_id. Vendor identity
  //     is org-wide here — 224 of 243 vendors have a NULL llc_id and 206 are
  //     1099 contractors who work across LLCs — so any LLC filter would empty
  //     the picker for almost every transaction. Do not add one.
  const { data: vendors = [] } = useQuery({
    queryKey: VENDORS_QUERY_KEY,
    queryFn: async () => {
      // EVERY vendor, inactive included (owner decision 2026-11-23): a payee
      // who has stopped working with us was still paid this year and still
      // gets a 1099, so coding a check to them must be possible. Active rows
      // sort first; inactive ones are searchable and tagged "Inactive", never
      // offered on the idle browse list. Picking one changes nothing about it.
      return listAll("Vendor", "display_name");
    },
  });

  // Sorted here, not in the queryFn: ExpenseCoding shares this cache key and
  // may be the one that fills it.
  const sortedVendors = useMemo(
    () =>
      [...vendors].sort(
        (a, b) =>
          Number(a.is_active === false) - Number(b.is_active === false) ||
          vendorLabel(a).localeCompare(vendorLabel(b)),
      ),
    [vendors],
  );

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

  // The idle browse list. Contractors are kept out of it because ~206 of the
  // ~240 active vendors are 1099 contractors and they'd bury the handful of
  // real companies a coder is usually looking for.
  const browsableVendors = useMemo(
    () =>
      sortedVendors.filter(
        (v) => v.is_active !== false && (!hideContractors || v.payee_type !== "1099_contractor"),
      ),
    [sortedVendors, hideContractors],
  );

  // SEARCH IS NEVER FILTERED BY payee_type. Hiding contractors from the idle
  // list is a decluttering choice; hiding them from search made real, active,
  // correctly-configured vendors look like they didn't exist (e.g. Filipe
  // Naikaso — active, payee_type='1099_contractor', linked to his staff record,
  // and simply absent from the dropdown). Typing a name now searches every
  // active vendor, contractor or not, and contractor hits are badged so the
  // coder knows what they're picking.
  const filtered = useMemo(() => {
    if (!q) return browsableVendors.slice(0, 50);
    return sortedVendors.filter((v) => haystack(v).includes(q)).slice(0, 50);
  }, [sortedVendors, browsableVendors, q]);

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
                  <span className="flex items-center gap-1.5">
                    <span className="font-medium truncate">{vendorLabel(v)}</span>
                    {v.is_active === false && (
                      <span className="shrink-0 text-[10px] leading-none px-1.5 py-0.5 rounded border bg-muted text-muted-foreground">
                        Inactive
                      </span>
                    )}
                    {v.payee_type === "1099_contractor" && (
                      <span className="shrink-0 text-[10px] leading-none px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-700">
                        1099
                      </span>
                    )}
                  </span>
                  {v.legal_name && v.legal_name !== vendorLabel(v) && (
                    <span className="block text-xs text-muted-foreground truncate">{v.legal_name}</span>
                  )}
                </span>
              </button>
            ))}

            {/* Contractors are off the idle list but ARE searchable — say so,
                otherwise the picker reads as "this vendor doesn't exist". */}
            {hideContractors && !q && (
              <div className="px-3 py-2 text-[11px] text-muted-foreground border-t">
                Type to search all vendors, including 1099 contractors and inactive vendors.
              </div>
            )}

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
