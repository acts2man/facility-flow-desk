import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search, Landmark, UserCheck, UserX, Users, EyeOff } from "lucide-react";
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
import { cn } from "@/lib/utils";

/**
 * Status tabs. The filter is on admin_personnel.is_active (boolean, NOT NULL,
 * default true): true = Active, false = Inactive. The page always opens on
 * "active"; the choice is plain component state and is never remembered.
 */
const STATUS_TABS = [
  {
    key: "active",
    label: "Active",
    icon: UserCheck,
    match: (p) => p.is_active === true,
    selected: "bg-primary text-primary-foreground border-primary shadow-sm",
    idle: "bg-background text-foreground border-border hover:bg-muted",
    badgeSelected: "bg-primary-foreground/20 text-primary-foreground",
    badgeIdle: "bg-primary/10 text-primary",
  },
  {
    key: "inactive",
    label: "Inactive",
    icon: UserX,
    match: (p) => p.is_active !== true,
    selected: "bg-amber-500 text-white border-amber-500 shadow-sm dark:bg-amber-500 dark:text-amber-950",
    idle: "bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700 dark:hover:bg-amber-900/50",
    badgeSelected: "bg-white/25 text-white dark:bg-amber-950/25 dark:text-amber-950",
    badgeIdle: "bg-orange-500 text-white dark:bg-orange-500 dark:text-white",
  },
  {
    key: "all",
    label: "All People",
    icon: Users,
    match: () => true,
    selected: "bg-slate-800 text-white border-slate-800 shadow-sm dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100",
    idle: "bg-background text-foreground border-border hover:bg-muted",
    badgeSelected: "bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900",
    badgeIdle: "bg-muted text-muted-foreground",
  },
];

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
  const [statusTab, setStatusTab] = useState("active");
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

  // Tab counts ignore the search box, so each badge always shows the size of
  // that whole tab.
  const tabCounts = useMemo(() => {
    const counts = {};
    for (const t of STATUS_TABS) counts[t.key] = people.filter(t.match).length;
    return counts;
  }, [people]);

  const activeTab = STATUS_TABS.find(t => t.key === statusTab) || STATUS_TABS[0];

  // Search runs within the selected tab only.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const inTab = people.filter(activeTab.match);
    const list = q
      ? inTab.filter(p =>
          `${p.full_legal_name || ""} ${p.preferred_name || ""}`.toLowerCase().includes(q))
      : inTab;
    return [...list].sort((a, b) =>
      (a.full_legal_name || "").localeCompare(b.full_legal_name || ""));
  }, [people, search, activeTab]);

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

      <div role="tablist" aria-label="Filter by status" className="flex flex-wrap gap-2 mb-3">
        {STATUS_TABS.map(t => {
          const isSel = t.key === statusTab;
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={isSel}
              onClick={() => setStatusTab(t.key)}
              className={cn(
                "inline-flex items-center gap-2 h-12 px-5 rounded-lg border-2 text-base font-bold transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                isSel ? t.selected : t.idle,
              )}
            >
              <Icon className="w-5 h-5" />
              {t.label}
              <span
                className={cn(
                  "min-w-[1.75rem] px-2 py-0.5 rounded-full text-sm font-bold text-center",
                  isSel ? t.badgeSelected : t.badgeIdle,
                )}
              >
                {isLoading ? "…" : tabCounts[t.key]}
              </span>
            </button>
          );
        })}
      </div>

      {statusTab !== "active" && (
        <div className="flex items-center gap-2 mb-3 px-3 py-1.5 rounded-md border border-amber-300 bg-amber-50 text-amber-900 text-sm font-medium dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <EyeOff className="w-4 h-4 shrink-0" />
          {statusTab === "inactive"
            ? "Showing inactive people"
            : "Showing inactive people (All People includes Active and Inactive)"}
        </div>
      )}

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
          title={search ? "No matches" : people.length === 0 ? "No records yet" : `No ${activeTab.label.toLowerCase()} people`}
          description={search
            ? `No one in the ${activeTab.label} tab matches that name.`
            : people.length === 0
              ? "Add an executive, owner, administrator or consultant to get started."
              : "Switch tabs to see the rest of the directory."}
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
                    <Badge
                      variant={p.is_active ? "default" : "outline"}
                      className={cn("text-xs", !p.is_active && "bg-muted text-muted-foreground")}
                    >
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
