import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Link } from "react-router-dom";
import { Users, Clock, Search, ExternalLink, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";

const PROFILE_TYPE_COLORS = {
  recuperative: "bg-purple-50 text-purple-700 border-purple-200",
  long_term:    "bg-blue-50 text-blue-700 border-blue-200",
  private_pay:  "bg-emerald-50 text-emerald-700 border-emerald-200",
  supplemental: "bg-amber-50 text-amber-700 border-amber-200",
};

const STATUS_COLORS = {
  "active":   "bg-emerald-50 text-emerald-700 border-emerald-200",
  "inactive": "bg-gray-100 text-gray-600 border-gray-200",
};

export default function BillingProfiles() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const qc = useQueryClient();

  const { data: profiles = [], isLoading } = useQuery({ queryKey: ["billing-profiles"], queryFn: () => base44.entities.BillingProfile.list("-created_date") });

  const handleDelete = async () => {
    if (!deleteTarget) return;
    await base44.entities.BillingProfile.delete(deleteTarget);
    qc.invalidateQueries({ queryKey: ["billing-profiles"] });
    setDeleteTarget(null);
  };
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  const pendingAuth = profiles.filter(p => p.authorization_required && !p.authorization_start_date && p.status === "active").length;
  const nearCap = profiles.filter(p => p.billing_type === "recuperative" && p.recoup_override === false).length;

  const filtered = useMemo(() => profiles.filter(p => {
    if (statusFilter !== "all" && p.status !== statusFilter) return false;
    if (typeFilter !== "all" && p.billing_type !== typeFilter) return false;
    if (search) {
      const r = residentMap[p.resident_id];
      const name = r ? `${r.first_name} ${r.last_name}`.toLowerCase() : "";
      const payer = (p.payer_name || "").toLowerCase();
      return name.includes(search.toLowerCase()) || payer.includes(search.toLowerCase());
    }
    return true;
  }), [profiles, statusFilter, typeFilter, search, residentMap]);

  return (
    <div>
      <PageHeader title="Billing Profiles" description="Resident payer contracts — managed from each resident's detail page" />

      {pendingAuth > 0 && (
        <div className="flex items-center gap-2 p-3 mb-4 bg-yellow-50 border border-yellow-200 rounded-lg text-sm text-yellow-800">
          <Clock className="w-4 h-4" />
          <span><strong>{pendingAuth}</strong> profile{pendingAuth > 1 ? "s" : ""} awaiting authorization</span>
        </div>
      )}

      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input placeholder="Search resident or payer..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 h-8 text-xs" />
        </div>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-36 h-8 text-xs"><SelectValue placeholder="All Types" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="recuperative">Recuperative</SelectItem>
            <SelectItem value="long_term">Long-Term</SelectItem>
            <SelectItem value="private_pay">Private Pay</SelectItem>
            <SelectItem value="supplemental">Supplemental</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36 h-8 text-xs"><SelectValue placeholder="All Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : filtered.length === 0 ? (
            <EmptyState icon={Users} title="No billing profiles" description="Billing profiles are created from each resident's detail page under the Billing tab." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead>Payer</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Rate</TableHead>
                  <TableHead className="hidden md:table-cell">Start</TableHead>
                  <TableHead className="hidden lg:table-cell">Days</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map(p => {
                  const r = residentMap[p.resident_id];
                  return (
                    <TableRow key={p.id}>
                      <TableCell className="font-medium text-sm">
                        {r ? `${r.first_name} ${r.last_name}` : <span className="text-muted-foreground italic">Unknown</span>}
                      </TableCell>
                      <TableCell className="text-sm">
                        <p>{p.payer_name || "—"}</p>
                        <p className="text-xs text-muted-foreground">{p.payer_type}</p>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs capitalize ${PROFILE_TYPE_COLORS[p.billing_type] || ""}`}>
                          {p.billing_type?.replace(/_/g," ")}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-sm">
                        ${(p.rate_amount || 0).toFixed(2)}
                        <span className="text-xs text-muted-foreground ml-1">/{p.rate_type}</span>
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                        {p.start_date ? (() => { try { return format(parseISO(p.start_date), "MMM d, yyyy"); } catch { return p.start_date; } })() : "—"}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-xs">
                        {p.billing_type === "recuperative" ? (
                          <span className="text-purple-600 font-medium">Recuperative</span>
                        ) : "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs capitalize ${STATUS_COLORS[p.status] || ""}`}>{p.status}</Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          {r && (
                            <Link to={`/residents/${p.resident_id}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                              <ExternalLink className="w-3 h-3" />View
                            </Link>
                          )}
                          <button
                            onClick={() => setDeleteTarget(p.id)}
                            className="text-destructive hover:text-destructive/80 transition-colors"
                            title="Delete profile"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>


      <AlertDialog open={!!deleteTarget} onOpenChange={v => { if (!v) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Billing Profile?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete this billing profile. This action cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}