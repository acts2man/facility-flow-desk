import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canAccess } from "@/lib/permissions";
import { displayActor } from "@/lib/billingAudit";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { Search, ShieldAlert, AlertCircle, Users } from "lucide-react";

export default function BulkVendorSetup() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const allowed = canAccess(functionalRole, user?.role, "/bulk-vendor-setup");

  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [running, setRunning] = useState(false);

  const { data: staff = [], isLoading: staffLoading } = useQuery({
    queryKey: ["all-staff-bulk"],
    queryFn: () => listAll("Staff", "-created_date"),
    enabled: allowed,
  });

  const { data: vendors = [], isLoading: vendorsLoading } = useQuery({
    queryKey: ["vendors-all"],
    queryFn: () => listAll("Vendor", ""),
    enabled: allowed,
  });

  const linkedStaffIds = useMemo(
    () => new Set(vendors.filter(v => v.staff_id).map(v => v.staff_id)),
    [vendors]
  );

  const candidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return staff
      .filter(s => !linkedStaffIds.has(s.id))
      .filter(s => s.status !== "terminated")
      .filter(s => {
        if (!q) return true;
        const hay = `${s.full_name || ""} ${s.first_name || ""} ${s.last_name || ""} ${s.email || ""}`.toLowerCase();
        return hay.includes(q);
      });
  }, [staff, linkedStaffIds, search]);

  const toggle = (id) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => {
    if (selected.size === candidates.length) setSelected(new Set());
    else setSelected(new Set(candidates.map(s => s.id)));
  };

  const handleCreate = async () => {
    if (selected.size === 0) return;
    setRunning(true);
    const me = await base44.auth.me().catch(() => null);
    const changedBy = displayActor(me);
    const changedAt = new Date().toISOString();
    const idToStaff = Object.fromEntries(staff.map(s => [s.id, s]));
    let created = 0;
    let failed = 0;

    for (const sid of Array.from(selected)) {
      const s = idToStaff[sid];
      if (!s) continue;
      const displayName = (s.full_name || `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.email || "").trim();
      if (!displayName) { failed++; continue; }
      const payload = {
        payee_type: "1099_contractor",
        display_name: displayName,
        legal_name: s.full_name || displayName,
        tax_id_encrypted: s.tax_id_encrypted || undefined,
        tax_id_last4: s.tax_id_last4 || undefined,
        tax_id_type: s.tax_id_type || undefined,
        address_street: s.address_street || undefined,
        address_city: s.address_city || undefined,
        address_state: s.address_state || undefined,
        address_zip: s.address_zip || undefined,
        staff_id: s.id,
        is_active: true,
        created_at: changedAt,
        created_by_user_id: me?.id || undefined,
      };
      try {
        const v = await base44.entities.Vendor.create(payload);
        created++;
        try {
          await base44.entities.VendorAuditLog.create({
            vendor_id: v.id,
            change_type: "other",
            old_value: "",
            new_value: JSON.stringify({ display_name: displayName, payee_type: "1099_contractor", staff_id: s.id }),
            changed_by: changedBy,
            changed_at: changedAt,
            notes: "Bulk-created from Staff record",
          });
        } catch (err) {
          console.warn("VendorAuditLog write failed (non-fatal):", err.message);
        }
      } catch (err) {
        failed++;
        console.error("Bulk vendor create failed", { staff_id: s.id, error: err.message });
      }
    }

    setRunning(false);
    setSelected(new Set());
    qc.invalidateQueries({ queryKey: ["vendors-all"] });
    if (failed === 0) toast({ title: `Created ${created} vendor${created === 1 ? "" : "s"}` });
    else if (created === 0) toast({ title: "All creates failed", variant: "destructive" });
    else toast({ title: `Partial: ${created} created, ${failed} failed`, variant: "destructive" });
  };

  if (!allowed) {
    return (
      <div className="p-8 max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="w-4 h-4 text-destructive" />
              Access denied
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            You don't have access to bulk vendor setup.
          </CardContent>
        </Card>
      </div>
    );
  }

  const loading = staffLoading || vendorsLoading;

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <Users className="w-5 h-5" /> Bulk Vendor Setup
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Staff members without a linked Vendor record. Select and create — each becomes a <strong>1099 Contractor</strong> Vendor by default.
          Tax/address fields are copied from the Staff record at creation; future edits are independent.
        </p>
      </div>

      <Card className="mb-4">
        <CardContent className="pt-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search staff…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <span className="text-xs text-muted-foreground">
              {loading ? "Loading…" : `${candidates.length} staff without vendor`}
              {selected.size > 0 && ` · ${selected.size} selected`}
            </span>
            <Button
              size="sm"
              disabled={selected.size === 0 || running}
              onClick={handleCreate}
              className="ml-auto"
            >
              {running ? "Creating…" : `Create ${selected.size} Vendor${selected.size === 1 ? "" : "s"}`}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {candidates.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground">
              <AlertCircle className="w-6 h-6 mx-auto mb-2 opacity-50" />
              {loading ? "Loading…" : "No staff without a linked Vendor."}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={selected.size === candidates.length && candidates.length > 0}
                      onCheckedChange={toggleAll}
                    />
                  </TableHead>
                  <TableHead>Staff Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Has Tax ID</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {candidates.map(s => (
                  <TableRow key={s.id} className={selected.has(s.id) ? "bg-primary/5" : ""}>
                    <TableCell>
                      <Checkbox checked={selected.has(s.id)} onCheckedChange={() => toggle(s.id)} />
                    </TableCell>
                    <TableCell className="font-medium">
                      {s.full_name || `${s.first_name || ""} ${s.last_name || ""}`.trim() || "—"}
                    </TableCell>
                    <TableCell><Badge variant="outline" className="text-[10px] capitalize">{s.role || "—"}</Badge></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{s.email || "—"}</TableCell>
                    <TableCell>
                      {s.tax_id_last4 ? (
                        <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]">Yes</Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px]">No</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={s.status === "active" ? "bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]" : "text-[10px]"}>
                        {s.status || "—"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
