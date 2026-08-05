import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search, Landmark } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import AdminPersonnelDetail from "@/components/adminPersonnel/AdminPersonnelDetail";
import AdminPersonnelFormDialog from "@/components/adminPersonnel/AdminPersonnelFormDialog";
import { listAdminPersonnel, relationshipLabel } from "@/lib/adminPersonnelData";
import { useAuth } from "@/lib/AuthContext";
import { canAccessAdminPersonnel } from "@/lib/permissions";

/**
 * Administrative Personnel — the executive-only directory of non-caregiver
 * people (executives, owners, administrators, consultants) whose records hold
 * address, compensation, SSN and banking details.
 *
 * These people are deliberately NOT in the caregiver staff directory, and this
 * page never calls them "staff".
 *
 * ACCESS
 * The route is already blocked for non-execs by Layout's Access Denied panel
 * (canAccess → ADMIN_PERSONNEL_PATHS in src/lib/permissions.js), so this page
 * does not mount at all for them and fires no request. The guard below is a
 * second, independent stop: it keeps the query from running if this component
 * is ever rendered outside that layout.
 *
 * DATA
 * The list comes from get_admin_personnel(). A direct select on the table is
 * NOT an option — its SELECT policy is `USING (false)`, so a plain query would
 * quietly return zero rows and render as "no records". See adminPersonnelData.
 */
export default function AdminPersonnel() {
  const { user } = useAuth();
  const isExec = canAccessAdminPersonnel(user?.role);

  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const { data: people = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: ["admin-personnel"],
    queryFn: () => listAdminPersonnel(),
    enabled: isExec,
    // The rows carry SSN last-4 and banking last-4; don't leave them sitting in
    // the cache after the exec navigates away.
    gcTime: 0,
    staleTime: 0,
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? people.filter(p =>
          `${p.full_legal_name || ""} ${p.preferred_name || ""}`.toLowerCase().includes(q))
      : people;
    return [...list].sort((a, b) =>
      (a.full_legal_name || "").localeCompare(b.full_legal_name || ""));
  }, [people, search]);

  // Read the selected person back out of the live list so a secret update
  // refreshes the panel's last-4 without any second copy of the row in state.
  const selected = useMemo(
    () => people.find(p => p.id === selectedId) || null,
    [people, selectedId],
  );

  const openAdd = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (person) => { setEditing(person); setFormOpen(true); };

  if (!isExec) return null;

  return (
    <div>
      <PageHeader
        title="Administrative Personnel"
        description="Executives, owners, administrators and consultants. Visible to executives only."
      >
        <Button onClick={openAdd}><Plus className="w-4 h-4 mr-1.5" />Add Person</Button>
      </PageHeader>

      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by name"
            className="w-64 pl-8"
          />
        </div>
        <span className="text-sm text-muted-foreground">
          {filtered.length} {filtered.length === 1 ? "person" : "people"}
        </span>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : isError ? (
        <EmptyState
          icon={Landmark}
          title="Could not load the directory"
          description={error?.message || "Try again, or contact an administrator if this continues."}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Landmark}
          title={search ? "No matches" : "No records yet"}
          description={search
            ? "No one in the directory matches that name."
            : "Add an executive, owner, administrator or consultant to get started."}
        />
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Relationship</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(p => (
                <TableRow
                  key={p.id}
                  className="cursor-pointer"
                  onClick={() => setSelectedId(p.id)}
                >
                  <TableCell className="font-medium">
                    {p.full_legal_name}
                    {p.preferred_name && p.preferred_name !== p.full_legal_name && (
                      <span className="text-muted-foreground font-normal"> ({p.preferred_name})</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{p.title || "—"}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-xs">
                      {relationshipLabel(p.relationship_type)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={p.is_active ? "default" : "outline"} className="text-xs">
                      {p.is_active ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <AdminPersonnelDetail
        open={!!selected}
        onOpenChange={(v) => { if (!v) setSelectedId(null); }}
        person={selected}
        onEdit={openEdit}
        onRefresh={refetch}
      />

      <AdminPersonnelFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        person={editing}
        onSaved={refetch}
      />
    </div>
  );
}
