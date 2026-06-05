import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/residents")({
  head: () => ({
    meta: [{ title: "Residents — Sacramento Senior Care" }],
  }),
  component: Page,
});

type Resident = {
  id: string;
  first_name: string | null;
  middle_name: string | null;
  last_name: string | null;
  status: string | null;
  profile_image_url: string | null;
  assigned_facility_id: string | null;
};

type Facility = {
  id: string;
  name: string | null;
  home_number: string | number | null;
  address: string | null;
};

function initialsOf(first?: string | null, last?: string | null) {
  return `${(first ?? "").charAt(0)}${(last ?? "").charAt(0)}`.toUpperCase() || "?";
}

function fullName(r: Resident) {
  return [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(" ");
}

function statusPill(status: string | null) {
  const s = (status ?? "").toLowerCase();
  const label =
    s === "active"
      ? "Placed"
      : s
        ? s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
        : "—";
  const cls =
    s === "active"
      ? "bg-blue-600 text-white"
      : s === "pending" || s === "lead"
        ? "bg-amber-500 text-white"
        : s === "hospitalized"
          ? "bg-red-600 text-white"
          : s === "on_hold"
            ? "bg-indigo-600 text-white"
            : s === "discharged" || s === "inactive" || s === "moved_out"
              ? "bg-gray-500 text-white"
              : s === "deceased"
                ? "bg-slate-700 text-white"
                : "bg-gray-500 text-white";
  return (
    <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", cls)}>
      {label}
    </span>
  );
}

function Page() {
  const [residents, setResidents] = useState<Resident[]>([]);
  const [facilities, setFacilities] = useState<Record<string, Facility>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      const [{ data: rData }, { data: fData }] = await Promise.all([
        supabase
          .from("resident")
          .select("id,first_name,middle_name,last_name,status,profile_image_url,assigned_facility_id")
          .or("is_soft_deleted.is.null,is_soft_deleted.eq.false")
          .order("last_name", { ascending: true }),
        supabase.from("facility").select("id,name,home_number,address"),
      ]);
      if (!active) return;
      setResidents((rData as Resident[]) ?? []);
      const map: Record<string, Facility> = {};
      for (const f of (fData as Facility[]) ?? []) map[f.id] = f;
      setFacilities(map);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <PageHeader
        title="Residents"
        subtitle="Manage resident records"
        actions={<Button>Add Resident</Button>}
      />
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Facility</th>
              <th className="px-4 py-3">Address</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                  Loading…
                </td>
              </tr>
            ) : residents.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                  No residents found.
                </td>
              </tr>
            ) : (
              residents.map((r) => {
                const f = r.assigned_facility_id ? facilities[r.assigned_facility_id] : undefined;
                const facilityLabel = f
                  ? f.home_number
                    ? `#${f.home_number} ${f.name ?? ""}`.trim()
                    : (f.name ?? "—")
                  : "—";
                return (
                  <tr key={r.id} className="transition-colors hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        {r.profile_image_url ? (
                          <img
                            src={r.profile_image_url}
                            alt=""
                            className="h-9 w-9 rounded-full object-cover"
                          />
                        ) : (
                          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-xs font-medium text-slate-600">
                            {initialsOf(r.first_name, r.last_name)}
                          </div>
                        )}
                        <Link
                          to="/residents/$id"
                          params={{ id: r.id }}
                          className="font-medium text-blue-600 hover:underline"
                        >
                          {fullName(r) || "—"}
                        </Link>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{facilityLabel}</td>
                    <td className="px-4 py-3 text-slate-700">{f?.address ?? "—"}</td>
                    <td className="px-4 py-3">{statusPill(r.status)}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="icon" aria-label="Edit">
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Delete"
                          className="text-red-600 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
